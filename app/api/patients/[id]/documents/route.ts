import { NextResponse } from "next/server";
import { selectRequestStaffEnvelope } from "@/lib/staff-session-admission";
import { NO_STORE } from "@/lib/canonical-patient-http";
import { SIGNATURE_MISMATCH_MESSAGE as CANONICAL_SIGNATURE_MESSAGE, canonicalDocumentFailure, commandCanonicalDocumentUpload, parseCanonicalDocumentUpload, readCanonicalPatientDocuments } from "@/lib/canonical-documents";
import { ClinicalMutationAuthorityError } from "@/lib/clinical-mutation-authority";
import { isDocumentAcquisitionDate } from "@/lib/document-acquisition-date";
import {
  DocumentAssociationError, getSettings, listPatientDocuments, recordAudit, recordAuthorizedDocument,
  validateDocumentAssociations,
} from "@/lib/db";
import { putFile, storageStatus } from "@/lib/files";
import { imageSize } from "@/lib/imageSize";
import { isAdmin } from "@/lib/roles";
import { DEFAULT_MAX_BYTES, isDocumentKind, validateUpload } from "@/lib/storage";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { bodyErrorResponse, readBoundedFormData } from "@/lib/http-body";
import { UPLOAD_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { contentMatchesMimeType, SIGNATURE_MISMATCH_MESSAGE } from "@/lib/magic-bytes";
import { CONSENT_RECORD_NOTE_LIMIT, DOCUMENT_NOTE_LIMIT, parseStoredConsent } from "@/lib/consent-record";

const CONSENT_NOTE_INVALID_MESSAGE = "بيانات الإقرار ناقصة أو أطول من الحد المسموح، فلم يُحفظ شيء. أعد فتح نموذج الإقرار وحاول مجددًا.";

export const dynamic = "force-dynamic";

/**
 * أشعة المريض ومستنداته.
 *
 * الملفّ يُكتب على القرص **قبل** أن يُسجَّل وصفه: ملفٌّ بلا صفٍّ في القاعدة نفايةٌ
 * صامتة تُنظَّف لاحقًا، وصفٌّ بلا ملفّ سجلٌّ يَعِد بأشعةٍ لا توجد — والثاني أسوأ،
 * لأن الطبيب يبني عليه.
 */


const denied = () =>
  NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });

const patientIdFrom = async (context: { params: Promise<{ id: string }> }) => {
  const { id } = await context.params;
  const value = Number(id);
  return Number.isInteger(value) && value > 0 ? value : null;
};

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  /* M2 slice 75: clinical.xrays.view inside the patient scope; hidden ones only with patients.documents.delete. */
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  if (selected.kind === "canonical") {
    const canonicalId = await patientIdFrom(context);
    if (!canonicalId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400, headers: NO_STORE });
    try { return NextResponse.json(await readCanonicalPatientDocuments(selected.handle, canonicalId), { headers: NO_STORE }); }
    catch (error) { return canonicalDocumentFailure(error, "تعذّر تحميل المستندات."); }
  }
  const session = await requireSession();
  if (!session) return denied();
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });

  /* صلاحيات الوكيل المساعد + عزل V2: الطبيب بلا صلاحية الأشعة ممنوع، ومن يملكها
     لا يرى إلا أشعة مرضاه — الفحص في الخادم لا في الشاشة. */
  if (!(await canAccessPatient(session, patientId, "canViewXrays"))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول إلى مستندات هذا المريض." }, { status: 403 });
  }

  try {
    const storage = await storageStatus();
    return NextResponse.json({
      documents: await listPatientDocuments(patientId, isAdmin(session.role)),
      // الشاشة تحتاج أن تعرف قبل أن يختار المستخدم ملفًّا — لا بعد أن يرفعه فيفشل.
      storageReady: storage.ready,
      storageMessage: storage.ready ? null : storage.message,
    });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المستندات." }, { status: 500 });
  }
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  /* M2 slice 75: one admitted clinical.xrays.upload transaction; admission before any disk write. */
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  if (selected.kind === "canonical") {
    let canonicalForm: FormData;
    try { canonicalForm = await readBoundedFormData(request, UPLOAD_BODY_LIMIT_BYTES); } catch (error) {
      return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE });
    }
    try {
      const result = await commandCanonicalDocumentUpload(selected.handle, (await context.params).id, parseCanonicalDocumentUpload(canonicalForm));
      if (result.kind === "rejected_signature") return NextResponse.json({ message: CANONICAL_SIGNATURE_MESSAGE }, { status: 400, headers: NO_STORE });
      return NextResponse.json(result.document, { status: 201, headers: NO_STORE });
    } catch (error) { return canonicalDocumentFailure(error, "تعذّر حفظ الملف. أعد المحاولة."); }
  }
  const session = await requireSession();
  if (!session) return denied();
  const patientId = await patientIdFrom(context);
  if (!patientId) return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400 });

  /* صلاحيات الوكيل المساعد + عزل V2: رفع الأشعة بابٌ يغلقه المدير، والعزل قائم
     حتى على المسموح له — الكتابة أضيق من القراءة دائمًا. */
  if (!(await canAccessPatient(session, patientId, "canUploadXrays"))) {
    return NextResponse.json({ message: "غير مصرّح لك بالوصول إلى مستندات هذا المريض." }, { status: 403 });
  }

  const storage = await storageStatus();
  if (!storage.ready) {
    // ٥٠٣ لا ٥٠٠: العطل في التهيئة لا في الطلب، والرسالة تقول ما يُضبط.
    return NextResponse.json({ message: storage.message }, { status: 503 });
  }

  let form: FormData;
  try {
    /* (P2/S8) multipart محدود القراءة: بلا حد، جسم غير معلن الحجم يستهلك
       الذاكرة قبل أن يصل الملف إلى أي فحص. */
    form = await readBoundedFormData(request, UPLOAD_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ message: "اختر ملفًّا." }, { status: 400 });
  }

  const settings = await getSettings();
  const configured = Number(settings["documents.max_megabytes"]);
  const maxBytes = Number.isFinite(configured) && configured > 0
    ? Math.round(configured * 1024 * 1024) : DEFAULT_MAX_BYTES;

  const check = validateUpload({ mimeType: file.type, sizeBytes: file.size, maxBytes });
  if (!check.ok) return NextResponse.json({ message: check.message }, { status: 400 });

  const rawKind = form.get("kind");
  const kind = isDocumentKind(rawKind) ? rawKind : "other";
  const rawTitle = typeof form.get("title") === "string" ? String(form.get("title")).trim() : "";
  const title = (rawTitle || file.name || "مستند").slice(0, 120);
  const rawNote = typeof form.get("note") === "string" ? String(form.get("note")).trim() : "";
  const takenValues = form.getAll("takenOn");
  const rawTaken = takenValues[0];
  // Unknown remains absent/empty. An explicit invalid or ambiguous date must
  // not become unknown silently or reach file storage before a database error.
  if (takenValues.length > 1 || (rawTaken !== undefined && rawTaken !== "" && !isDocumentAcquisitionDate(rawTaken))) {
    return NextResponse.json({ message: "تاريخ التصوير غير صالح؛ أدخل تاريخًا صحيحًا أو اتركه غير معلوم." }, { status: 400 });
  }
  const takenOn = typeof rawTaken === "string" && rawTaken !== "" ? rawTaken : null;
  /* (Codex P1 on #291) A signed consent's structured note (JSON from the consent form) is its record: the reprint reads it
     strictly (`parseStoredConsent`). It is kept whole up to a bound, never cut at 300 characters into invalid JSON, and a
     structured record the reprint could not read is refused before anything is written. A free-text note (a scanned paper
     consent from the generic upload) and every other document keep their 300-character note unchanged. */
  const consentRecord = kind === "consent" && rawNote.startsWith("{");
  if (consentRecord && (rawNote.length > CONSENT_RECORD_NOTE_LIMIT || parseStoredConsent(rawNote) === null)) {
    return NextResponse.json({ message: CONSENT_NOTE_INVALID_MESSAGE }, { status: 400 });
  }
  const note = !rawNote ? null : consentRecord ? rawNote : rawNote.slice(0, DOCUMENT_NOTE_LIMIT);
  // ربط صور التقويم: الحالة والشدّة التي صُوّرت فيها ودورُها ووجهُها — وألبوم
  // الجلسة يُبنى من هذا الربط، فالصورة التي بلا ربطٍ تضيع في الشبكة كلها.
  // Empty optional fields remain absent; malformed explicit references fail closed.
  const optionalId = (value: FormDataEntryValue | null): number | null | undefined => {
    if (value === null || value === "") return null;
    if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) && parsed <= 2147483647 ? parsed : undefined;
  };
  const visitId = optionalId(form.get("visitId"));
  const orthoCaseId = optionalId(form.get("orthoCaseId"));
  const adjustmentId = optionalId(form.get("adjustmentId"));
  if (visitId === undefined || orthoCaseId === undefined || adjustmentId === undefined) {
    return NextResponse.json({ message: new DocumentAssociationError().message }, { status: 400 });
  }
  const rawStage = form.get("photoStage");
  const photoStage = typeof rawStage === "string"
    && ["initial", "progress", "debond", "retention"].includes(rawStage) ? rawStage : null;
  const rawView = form.get("photoView");
  const photoView = typeof rawView === "string" && /^[a-z_]{3,30}$/.test(rawView)
    ? rawView.slice(0, 30) : null;

  try {
    await validateDocumentAssociations({ patientId, visitId, orthoCaseId, adjustmentId });
    const bytes = Buffer.from(await file.arrayBuffer());
    /* (P2/S9) بصمة المحتوى الفعلية (magic bytes): المُمَوّه يكتبه العميل —
       البايتات لا تكذب. ملف يقول image/png ومحتواه تنفيذي/نص ⇒ رفض قبل
       أي كتابة على القرص، والتخزين يبقى content-addressed كما هو. */
    if (!contentMatchesMimeType(bytes, file.type)) {
      await recordAudit({
        action: "document.upload.rejected_signature",
        entity: "patient_documents",
        entityId: String(patientId),
        details: { declared_mime: file.type, size: bytes.length },
        actor: session.username,
        actorRole: session.role,
      });
      return NextResponse.json({ message: SIGNATURE_MISMATCH_MESSAGE }, { status: 400 });
    }
    /* أبعاد الصورة من ترويسة الملف (من مستودع الوكيل الآخر) — بلا مكتبة:
       التراكب والمقارنة يرسمان فوق الشععة فيحتاجان مقاسها، و`null` ليست عطلًا
       فالمستندُ PDF لا أبعاد صورة له. */
    const dimensions = imageSize(bytes);
    const stored = await putFile(bytes, check.extension);
    const document = await recordAuthorizedDocument({
      patientId, visitId, kind, title,
      mimeType: file.type,
      sizeBytes: stored.sizeBytes,
      sha256: stored.sha256,
      storageKey: stored.key,
      note,
      takenOn,
      orthoCaseId,
      adjustmentId,
      photoStage,
      photoView,
      width: dimensions?.width ?? null,
      height: dimensions?.height ?? null,
    }, session);
    return NextResponse.json(document, { status: 201 });
  } catch (error) {
    if (error instanceof ClinicalMutationAuthorityError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    if (error instanceof DocumentAssociationError) {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    return NextResponse.json({ message: "تعذّر حفظ الملف. أعد المحاولة." }, { status: 500 });
  }
}
