import { NextResponse } from "next/server";
import { SETTINGS_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { requireSession } from "@/lib/session";
import { canAccessPatient } from "@/lib/patient-access";
import { ensureSchema, recordAudit } from "@/lib/db";
import { getHydratedOrthoWorkspace } from "@/lib/ortho-workspace-db";
import { logOrthoPrivacyAudit, resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { buildDeterministicEduCaseCode } from "@/lib/orthocore/aqlanAiEngine";
import { isExtraoralView } from "@/lib/orthocore/canvasTracingRenderer";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة." }, { status: 401 });

  let body: {
    caseId?: number | null;
    patientId?: string;
    format?: "pptx" | "pdf" | "print";
    anonymized?: boolean;
    approvedOnly?: boolean;
    selectedMediaIds?: string[];
    eyeMaskApplied?: boolean;
  };
  try {
    body = await readJsonBody<typeof body>(request, SETTINGS_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }

  const format = body.format || "pptx";
  const anonymized = Boolean(body.anonymized);
  const approvedOnly = body.approvedOnly !== false;

  // Resolve caseId from body.caseId or patientId ("ortho-case-123")
  let numericCaseId = Number(body.caseId);
  if ((!Number.isInteger(numericCaseId) || numericCaseId <= 0) && typeof body.patientId === "string") {
    const m = /ortho-case-(\d+)/.exec(body.patientId);
    if (m) numericCaseId = Number(m[1]);
  }

  await ensureSchema();
  const hydrated = Number.isInteger(numericCaseId) && numericCaseId > 0
    ? await getHydratedOrthoWorkspace(numericCaseId)
    : null;

  if (hydrated) {
    if (!(await canAccessPatient(session, hydrated.patient.id))) {
      return NextResponse.json({ message: "غير مصرّح لك بالوصول لهذه الحالة." }, { status: 403 });
    }
  } else if (body.patientId && /^\d+$/.test(body.patientId)) {
    if (!(await canAccessPatient(session, Number(body.patientId)))) {
      return NextResponse.json({ message: "غير مصرّح لك بالوصول لملف هذا المريض." }, { status: 403 });
    }
  }

  const perms = await resolveSessionOrthoPermissions(
    session,
    hydrated
      ? {
          patientId: String(hydrated.patient.id),
          caseId: String(hydrated.orthoCase.id),
          caseNumber: hydrated.workspace.caseNumber,
          doctorName: hydrated.orthoCase.responsibleDoctorName ?? undefined,
        }
      : { patientId: body.patientId },
  );

  if (perms.blindEntryMode) {
    return NextResponse.json(
      { message: "تصدير أو طباعة التقارير والعروض غير متاح في وضع الإدخال الأعمى." },
      { status: 403 },
    );
  }

  // Format-specific RBAC check
  if (format === "pptx") {
    if (!perms.isOwner && !perms.permissions["ortho.presentation.create"] && !perms.permissions["ortho.report.export"]) {
      return NextResponse.json({ message: "لا تملك صلاحية إنشاء وتصدير عروض الحالة (PPTX)." }, { status: 403 });
    }
  } else if (!perms.isOwner && !perms.permissions["ortho.report.print"] && !perms.permissions["ortho.report.export"]) {
    return NextResponse.json({ message: "لا تملك صلاحية طباعة أو تصدير تقارير التقويم." }, { status: 403 });
  }

  // Identifiable vs Anonymized export governance
  if (!anonymized) {
    if (!perms.isOwner && !perms.permissions["ortho.report.export"]) {
      return NextResponse.json(
        {
          message:
            "لا تملك صلاحية تصدير تقارير تحتوي على بيانات هوية المريض الكاملة (ortho.report.export). يرجى تفعيل خيار إخفاء الهوية للتعليم (Anonymize).",
        },
        { status: 403 },
      );
    }
  } else if (!perms.isOwner && !perms.permissions["ortho.presentation.anonymize"]) {
    return NextResponse.json(
      { message: "لا تملك صلاحية تصدير العروض مجهولة الهوية." },
      { status: 403 },
    );
  }

  // Clinical consent & approval checks when case workspace is loaded
  let anonymizedCaseCode: string | undefined;
  if (hydrated) {
    anonymizedCaseCode = buildDeterministicEduCaseCode(
      `${hydrated.workspace.id}:${hydrated.workspace.caseNumber}`,
    );

    const selectedSet = new Set(body.selectedMediaIds ?? []);
    const includedMedia =
      selectedSet.size > 0
        ? hydrated.workspace.media.filter((m) => selectedSet.has(m.id))
        : [];
    const hasClinicalPhotos = includedMedia.some((m) => m.mediaKind === "photo");
    const hasExtraoralFacePhotos = includedMedia.some(
      (m) => m.mediaKind === "photo" && isExtraoralView(m.viewType),
    );

    if (anonymized && hasClinicalPhotos && !hydrated.workspace.consents.photoEducationalConsent) {
      return NextResponse.json(
        {
          message:
            "لا يجوز تصدير الصور الفوتوغرافية السريرية لغرض تعليمي قبل توثيق «موافقة استخدام الصور للتعليم» في ملف المريض.",
        },
        { status: 403 },
      );
    }

    if (anonymized && hasExtraoralFacePhotos && body.eyeMaskApplied === false) {
      return NextResponse.json(
        {
          message:
            "يلزم تطبيق قناع إخفاء العينين/الهوية على الصور الوجهية خارج الفم قبل التصدير التعليمي.",
        },
        { status: 400 },
      );
    }

    if (!approvedOnly && !perms.isOwner && !perms.permissions["ortho.diagnosis.approve"]) {
      return NextResponse.json(
        {
          message:
            "تصدير المسودات غير المعتمدة محصور بالأطباء المصرّح لهم بالاعتماد أو مالك المركز؛ يرجى الإبقاء على خيار «السجلات المعتمدة فقط».",
        },
        { status: 403 },
      );
    }
  }

  await logOrthoPrivacyAudit({
    actorId: String(session.userId),
    actorName: session.username,
    actorRole: session.role,
    action: "presentation_exported",
    permissionKey: anonymized ? "ortho.presentation.anonymize" : "ortho.report.export",
    scopeType: "patient",
    scopeValue: hydrated ? String(hydrated.patient.id) : (body.patientId ?? null),
    details: `format=${format}, anonymized=${anonymized}, approvedOnly=${approvedOnly}, code=${anonymizedCaseCode ?? "N/A"}`,
  });

  await recordAudit({
    action: "ortho.presentation.export",
    entity: "ortho_report",
    entityId: hydrated ? String(hydrated.orthoCase.id) : (body.patientId || "case"),
    details: {
      format,
      anonymized,
      approvedOnly,
      anonymizedCaseCode: anonymized ? anonymizedCaseCode : undefined,
      mediaCount: body.selectedMediaIds?.length ?? 0,
    },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json({
    ok: true,
    anonymizedCaseCode: anonymized ? anonymizedCaseCode : undefined,
  });
}
