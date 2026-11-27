import { NextResponse } from "next/server";
import { UPLOAD_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readBoundedFormData } from "@/lib/http-body";
import { contentMatchesMimeType } from "@/lib/magic-bytes";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { CLINIC_TIME_ZONE, getOrthoCase, recordAudit, recordDocument } from "@/lib/db";
import { putFile } from "@/lib/files";
import { clinicDateString } from "@/lib/schedule";
import { resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { resolveActiveVisitIdForPatient } from "@/lib/ortho-adjustment-photos-db";

export const dynamic = "force-dynamic";

function isValidStlSignature(bytes: Buffer): boolean {
  if (bytes.length >= 84) {
    const triCount = bytes.readUInt32LE(80);
    if (triCount > 0 && triCount <= 1_000_000 && 84 + triCount * 50 === bytes.length) {
      return true;
    }
  }
  const head = bytes.subarray(0, Math.min(bytes.length, 4096)).toString("utf8").trimStart();
  return /^solid\b/i.test(head) && /\bfacet\s+normal\b/i.test(head) && /\bvertex\b/i.test(head);
}

function isValidObjSignature(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  const sample = bytes.subarray(0, Math.min(bytes.length, 32768)).toString("utf8");
  return /^v\s+[-+]?\d/m.test(sample) && /^f\s+\d/m.test(sample);
}

function isValidPlySignature(bytes: Buffer): boolean {
  if (bytes.length < 16) return false;
  const head = bytes.subarray(0, Math.min(bytes.length, 512)).toString("ascii");
  return /^ply\r?\n/.test(head) && /\bend_header\r?\n/.test(head);
}

export function detectVerifiedOrthoMediaExtension(filename: string, mime: string, bytes: Buffer): string | null {
  if (bytes.length === 0) return null;
  // Strict magic-byte verification for images & PDF
  if (contentMatchesMimeType(bytes, "image/jpeg")) return "jpg";
  if (contentMatchesMimeType(bytes, "image/png")) return "png";
  if (contentMatchesMimeType(bytes, "image/webp")) return "webp";
  if (contentMatchesMimeType(bytes, "application/pdf")) return "pdf";

  // Strict Part-10 DICOM preamble + DICM magic at offset 128
  if (bytes.length >= 132 && bytes.subarray(128, 132).toString("ascii") === "DICM") {
    return "dcm";
  }

  const ext = (filename.split(".").pop() || "").toLowerCase();
  if (ext === "stl" && isValidStlSignature(bytes)) return "stl";
  if (ext === "obj" && isValidObjSignature(bytes)) return "obj";
  if (ext === "ply" && isValidPlySignature(bytes)) return "ply";

  // Never trust bare extension or declared MIME without verified binary/ASCII signature
  void mime;
  return null;
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });
  const { id } = await context.params;
  const caseId = Number(id);
  if (!Number.isInteger(caseId) || caseId <= 0) {
    return NextResponse.json({ message: "رقم الحالة غير صالح." }, { status: 400 });
  }

  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  const orthoCase = await getOrthoCase(caseId, today);
  if (!orthoCase) return NextResponse.json({ message: "الحالة غير موجودة." }, { status: 404 });
  if (!(await canAccessPatient(session, orthoCase.patientId))) {
    return NextResponse.json({ message: "غير مصرّح لك برفع ملفات لهذا المريض." }, { status: 403 });
  }

  const perms = await resolveSessionOrthoPermissions(session, {
    patientId: String(orthoCase.patientId),
    caseNumber: String(caseId),
    doctorName: orthoCase.responsibleDoctorName ?? undefined,
    section: "media",
    tab: "media",
    field: "media",
    operation: "edit",
  });
  if (
    !perms.isOwner &&
    (!perms.permissions["ortho.module.access"] ||
      (!perms.permissions["ortho.photo.upload"] && !perms.permissions["ortho.photo.capture"]))
  ) {
    return NextResponse.json({ message: "لا تملك صلاحية رفع الصور أو الأشعة." }, { status: 403 });
  }

  let form: FormData;
  try {
    form = await readBoundedFormData(request, UPLOAD_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ message: "الملف مطلوب." }, { status: 400 });
  }
  if (file.size === 0 || file.size > 24 * 1024 * 1024) {
    return NextResponse.json({ message: "حجم الملف يتجاوز الحد المسموح (24MB)." }, { status: 400 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const ext = detectVerifiedOrthoMediaExtension(file.name, file.type, bytes);
  if (!ext) {
    return NextResponse.json({ message: "نوع الملف غير مدعوم أو التوقيع الثنائي للملف غير صالح." }, { status: 415 });
  }

  if ((ext === "dcm" || ext === "stl" || ext === "obj" || ext === "ply") && !perms.isOwner && !perms.permissions["ortho.tab.models3d"]) {
    return NextResponse.json({ message: "لا تملك صلاحية رفع ملفات النماذج ثلاثية الأبعاد أو CBCT." }, { status: 403 });
  }

  const takenOn = String(form.get("takenOn") || today);
  const date = new Date(takenOn + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(takenOn) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== takenOn) {
    return NextResponse.json({ message: "تاريخ التقاط الصورة غير صالح." }, { status: 400 });
  }
  const stored = await putFile(bytes, ext);
  const title = String(form.get("title") || file.name || `ortho-${Date.now()}`).slice(0, 140);
  const photoStage = String(form.get("photoStage") || "progress").slice(0, 40);
  const photoView = String(form.get("photoView") || "other").slice(0, 40);
  const kindRaw = String(form.get("kind") || "");
  const defaultKind =
    ext === "dcm"
      ? "cbct"
      : ext === "stl" || ext === "obj" || ext === "ply"
        ? "model_3d"
        : ext === "pdf"
          ? "pdf"
          : "photo";
  const kind = (
    kindRaw === "xray" ||
    kindRaw === "opg" ||
    kindRaw === "ceph" ||
    kindRaw === "photo" ||
    kindRaw === "pdf" ||
    kindRaw === "cbct" ||
    kindRaw === "model_3d"
      ? kindRaw
      : defaultKind
  ) as never;

  const explicitVisitIdRaw = Number(form.get("visitId") || 0);
  const resolvedVisitId =
    Number.isInteger(explicitVisitIdRaw) && explicitVisitIdRaw > 0
      ? explicitVisitIdRaw
      : await resolveActiveVisitIdForPatient(orthoCase.patientId, today);

  const canonicalMime =
    ext === "jpg"
      ? "image/jpeg"
      : ext === "png"
        ? "image/png"
        : ext === "webp"
          ? "image/webp"
          : ext === "pdf"
            ? "application/pdf"
            : ext === "dcm"
              ? "application/dicom"
              : "application/octet-stream";

  const doc = await recordDocument({
    patientId: orthoCase.patientId,
    visitId: resolvedVisitId,
    kind,
    title,
    mimeType: canonicalMime,
    sizeBytes: stored.sizeBytes,
    sha256: stored.sha256,
    storageKey: stored.key,
    note: String(form.get("note") || `مرفوع من مساحة التقويم المتقدمة — حالة #${caseId}`).trim().slice(0, 300),
    takenOn,
    uploadedBy: session.username,
    orthoCaseId: caseId,
    photoStage,
    photoView,
  });

  await recordAudit({
    action: "document.upload",
    entity: "patient_document",
    entityId: doc.id,
    details: {
      patientId: orthoCase.patientId,
      caseId,
      visitId: resolvedVisitId,
      title,
      ext,
      deduplicated: stored.deduplicated,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json(
    {
      documentId: doc.id,
      visitId: resolvedVisitId,
      url: `/api/documents/${doc.id}`,
      originalName: file.name,
      mimeType: doc.mimeType,
      size: stored.sizeBytes,
      deduplicated: stored.deduplicated,
    },
    { status: 201 },
  );
}
