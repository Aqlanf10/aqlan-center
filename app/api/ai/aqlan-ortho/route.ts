import { NextResponse } from "next/server";
import { getAiSettings } from "@/lib/ai";
import { buildToolConfirmationOffer, buildToolConfirmationPayload } from "@/lib/ai-confirmation";
import { executeAiChatWithFallback, listAiProviders } from "@/lib/ai-providers/registry";
import { NO_STORE } from "@/lib/canonical-patient-http";
import {
  canonicalAqlanOrthoAiGet,
  canonicalAqlanOrthoAiPost,
} from "@/lib/canonical-orthocore";
import { CLINIC_TIME_ZONE, getPool, recordAudit } from "@/lib/db";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import {
  countActorAiUsageWindow,
  detectWorkspaceDataConflicts,
  getHydratedOrthoWorkspace,
  listAqlanAiUsageLogs,
  logAqlanAiUsage,
} from "@/lib/ortho-workspace-db";
import {
  AQLAN_LOCAL_TEMPLATES,
  buildLocalCompletenessAudit,
  buildReportPresentationDraftHelper,
  detectClinicalPhiInPrompt,
  ORTHO_SCIENTIFIC_LIBRARY,
  resolveOrthoNavigationHelper,
} from "@/lib/orthocore/aqlanAiEngine";
import { canAccessPatient } from "@/lib/patient-access";
import { isAdmin } from "@/lib/roles";
import { clinicDateString } from "@/lib/schedule";
import { AI_CHAT_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const OFFICIAL_ASSISTANT_NAME = "AQLAN AI Assistant — عقلان المساعد الذكي";
const MAX_LOCAL_REQUESTS_PER_HOUR = 60;
const MAX_EXTERNAL_REQUESTS_PER_HOUR = 20;
const MAX_TOKENS_PER_HOUR = 80_000;
const POST_ROLES = new Set(["admin", "reception", "doctor"]);

const DEFAULT_REQUIRED_VIEWS_T0 = [
  "extraoral_frontal_rest",
  "extraoral_frontal_smile",
  "extraoral_profile_right",
  "intraoral_frontal",
  "intraoral_right_buccal",
  "intraoral_left_buccal",
  "intraoral_upper_occlusal",
  "intraoral_lower_occlusal",
  "panoramic_opg",
  "lateral_ceph",
];

async function resolveClinicAiRuntimeConfig(): Promise<{
  internalAiEnabled: boolean;
  externalAiEnabled: boolean;
  providerModel: string;
}> {
  let settingsEnabled = true;
  let configuredModel = "local-rules-v2";
  let hasActiveProvider = false;

  try {
    const [aiSettings, providers] = await Promise.all([
      getAiSettings().catch(() => null),
      listAiProviders().catch(() => []),
    ]);
    if (aiSettings && aiSettings.enabled === false) {
      settingsEnabled = false;
    }
    const activeProvider =
      providers.find((p) => p.enabled && p.isDefault) ??
      providers.find((p) => p.enabled) ??
      null;
    if (activeProvider) {
      hasActiveProvider = true;
      configuredModel = activeProvider.model || activeProvider.name || configuredModel;
    } else if (aiSettings?.model) {
      configuredModel = aiSettings.model;
    }
  } catch {
    // Safe fallback to local deterministic defaults
  }

  const internalAiEnabled =
    settingsEnabled && process.env.AQLAN_INTERNAL_AI_ENABLED !== "false";
  const externalAiEnabled = Boolean(
    settingsEnabled &&
      process.env.AQLAN_EXTERNAL_AI_ENABLED === "true" &&
      hasActiveProvider,
  );

  return {
    internalAiEnabled,
    externalAiEnabled,
    providerModel: configuredModel,
  };
}

async function computeLiveAdminTasksSummary(today: string) {
  const pool = getPool();
  const [visitsRes, orthoRes, draftAdjRes] = await Promise.all([
    pool.query<{
      total: string | number;
      waiting: string | number;
      in_chair: string | number;
      done: string | number;
    }>(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status IN ('waiting', 'called'))::int AS waiting,
         COUNT(*) FILTER (WHERE status = 'in_chair')::int AS in_chair,
         COUNT(*) FILTER (WHERE status IN ('done', 'finished'))::int AS done
       FROM visits
       WHERE (arrived_at AT TIME ZONE $1)::date = $2::date`,
      [CLINIC_TIME_ZONE, today],
    ),
    pool.query<{
      pending_diag: string | number;
      pending_plan: string | number;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE COALESCE(w.diagnosis_approved, FALSE) = FALSE)::int AS pending_diag,
         COUNT(*) FILTER (WHERE COALESCE(w.plan_approved, FALSE) = FALSE)::int AS pending_plan
       FROM ortho_cases c
       LEFT JOIN ortho_case_workspaces w ON w.case_id = c.id
       WHERE c.status IN ('active', 'retention')`,
    ),
    pool.query<{ draft_count: string | number }>(
      `SELECT COUNT(*)::int AS draft_count
       FROM ortho_adjustments a
       JOIN ortho_cases c ON c.id = a.case_id
       LEFT JOIN ortho_adjustment_locks l ON l.adjustment_id = a.id
       WHERE c.status IN ('active', 'retention')
         AND COALESCE(l.locked, FALSE) = FALSE`,
    ),
  ]);

  const v = visitsRes.rows[0];
  const o = orthoRes.rows[0];
  const d = draftAdjRes.rows[0];
  return {
    todayDate: today,
    todayVisitsTotal: Number(v?.total ?? 0),
    waitingCount: Number(v?.waiting ?? 0),
    inChairCount: Number(v?.in_chair ?? 0),
    doneCount: Number(v?.done ?? 0),
    pendingDiagnosisApprovals: Number(o?.pending_diag ?? 0),
    pendingPlanApprovals: Number(o?.pending_plan ?? 0),
    pendingDraftSessions: Number(d?.draft_count ?? 0),
  };
}

export async function GET() {
  const canonical = await canonicalAqlanOrthoAiGet();
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!isAdmin(session.role)) {
    return NextResponse.json(
      { message: "استعراض سجل استخدام عقلان المساعد الذكي محصور بمالك المركز أو مسؤول الصلاحيات." },
      { status: 403, headers: NO_STORE },
    );
  }

  const perms = await resolveSessionOrthoPermissions(session);
  if (!perms.isOwner && !perms.permissions["ortho.settings.manage"]) {
    return NextResponse.json(
      { message: "استعراض سجل استخدام عقلان المساعد الذكي محصور بمالك المركز أو مسؤول الصلاحيات." },
      { status: 403, headers: NO_STORE },
    );
  }

  const [logs, runtimeCfg] = await Promise.all([
    listAqlanAiUsageLogs(60),
    resolveClinicAiRuntimeConfig(),
  ]);

  return NextResponse.json(
    {
      assistantName: OFFICIAL_ASSISTANT_NAME,
      logs,
      internalAiEnabled: runtimeCfg.internalAiEnabled,
      externalAiEnabled: runtimeCfg.externalAiEnabled,
      providerModel: runtimeCfg.providerModel,
    },
    { headers: NO_STORE },
  );
}

export async function POST(request: Request) {
  const canonical = await canonicalAqlanOrthoAiPost(request);
  if (canonical) return canonical;

  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401, headers: NO_STORE });
  }
  if (!POST_ROLES.has(session.role)) {
    return NextResponse.json({ message: "استخدام عقلان المساعد الذكي غير مفعّل لدورك." }, { status: 403, headers: NO_STORE });
  }

  const perms = await resolveSessionOrthoPermissions(session);
  if (!perms.isOwner && !perms.permissions["ortho.ai.use"]) {
    return NextResponse.json({ message: "استخدام عقلان المساعد الذكي غير مفعّل لحسابك." }, { status: 403, headers: NO_STORE });
  }

  interface AqlanOrthoRequestBody {
    mode?: "local_deterministic" | "external_educational";
    action?:
      | "completeness_audit"
      | "data_conflict_check"
      | "patient_search"
      | "navigation_helper"
      | "prepare_appointment_booking"
      | "report_draft_helper"
      | "scientific_library"
      | "templates"
      | "admin_tasks"
      | "general_education";
    caseId?: number;
    patientId?: string;
    query?: string;
    bookingProposal?: {
      scheduledDate: string;
      scheduledTime?: string;
      durationMinutes?: number;
      reason?: string;
    };
    language?: "ar" | "en";
  }

  let body: AqlanOrthoRequestBody;
  try {
    body = await readJsonBody<AqlanOrthoRequestBody>(request, AI_CHAT_BODY_LIMIT_BYTES);
  } catch (error) {
    return bodyErrorResponse(error) ?? NextResponse.json({ message: "طلب غير صالح." }, { status: 400, headers: NO_STORE });
  }

  const mode = body.mode === "external_educational" ? "external_educational" : "local_deterministic";
  const action = body.action || "completeness_audit";
  const language = body.language === "en" ? "en" : "ar";
  const runtimeCfg = await resolveClinicAiRuntimeConfig();

  const usageWindow = await countActorAiUsageWindow(session.username, 60);
  const maxReqs = mode === "external_educational" ? MAX_EXTERNAL_REQUESTS_PER_HOUR : MAX_LOCAL_REQUESTS_PER_HOUR;
  if (usageWindow.requestCount >= maxReqs || usageWindow.totalTokens >= MAX_TOKENS_PER_HOUR) {
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action,
      modelName: runtimeCfg.providerModel,
      status: "rate_limited",
      summary: `Quota exceeded (${usageWindow.requestCount} reqs / ${usageWindow.totalTokens} tokens in 60m)`,
    });
    return NextResponse.json(
      {
        message:
          language === "ar"
            ? "تم تجاوز الحد المسموح لاستخدام المساعد الذكي خلال الساعة الحالية. يرجى الانتظار قليلًا."
            : "AI Assistant hourly rate or token quota exceeded. Please try again shortly.",
      },
      { status: 429, headers: NO_STORE },
    );
  }

  let numericCaseId = Number(body.caseId);
  if ((!Number.isInteger(numericCaseId) || numericCaseId <= 0) && typeof body.patientId === "string") {
    const m = /ortho-case-(\d+)/.exec(body.patientId);
    if (m) numericCaseId = Number(m[1]);
  }

  if (mode === "local_deterministic") {
    if (!runtimeCfg.internalAiEnabled) {
      return NextResponse.json(
        {
          message:
            language === "ar"
              ? "المحرك المحلي لعقلان المساعد الذكي معطّل حاليًا من إعدادات المركز."
              : "Internal AQLAN AI Assistant is currently disabled in clinic settings.",
        },
        { status: 403, headers: NO_STORE },
      );
    }

    if (action === "scientific_library") {
      const q = (body.query || "").trim().toLowerCase();
      const references = q
        ? ORTHO_SCIENTIFIC_LIBRARY.filter(
            (r) =>
              r.titleAr.toLowerCase().includes(q) ||
              r.titleEn.toLowerCase().includes(q) ||
              r.authors.toLowerCase().includes(q) ||
              r.source.toLowerCase().includes(q) ||
              r.summaryAr.toLowerCase().includes(q) ||
              r.summaryEn.toLowerCase().includes(q) ||
              r.clinicalIndicationsAr.toLowerCase().includes(q),
          )
        : [...ORTHO_SCIENTIFIC_LIBRARY];
      await logAqlanAiUsage({
        actorUsername: session.username,
        actorRole: session.role,
        mode,
        action,
        modelName: "aqlan-local-library-v2",
        summary: `Scientific query (${references.length} hits)`,
      });
      return NextResponse.json(
        {
          assistantName: OFFICIAL_ASSISTANT_NAME,
          mode,
          action,
          references,
          externalAiEnabled: runtimeCfg.externalAiEnabled,
        },
        { headers: NO_STORE },
      );
    }

    if (action === "templates") {
      await logAqlanAiUsage({
        actorUsername: session.username,
        actorRole: session.role,
        mode,
        action,
        modelName: "aqlan-local-templates-v2",
        summary: `Loaded ${AQLAN_LOCAL_TEMPLATES.length} clinical templates`,
      });
      return NextResponse.json(
        {
          assistantName: OFFICIAL_ASSISTANT_NAME,
          mode,
          action,
          templates: AQLAN_LOCAL_TEMPLATES,
          externalAiEnabled: runtimeCfg.externalAiEnabled,
        },
        { headers: NO_STORE },
      );
    }

    if (action === "navigation_helper") {
      const navTarget = resolveOrthoNavigationHelper(body.query || "", {
        canViewPatients: Boolean(perms.isOwner || (perms.permissions["ortho.module.access"] && !perms.blindEntryMode)),
        canViewAppointments: session.role === "admin" || session.role === "reception" || session.role === "doctor",
        canViewFinance: Boolean(perms.isOwner || (session.role === "admin" && perms.permissions["ortho.finance.view"])),
        canManageSettings: Boolean(perms.isOwner || perms.permissions["ortho.settings.manage"]),
      });
      await logAqlanAiUsage({
        actorUsername: session.username,
        actorRole: session.role,
        mode,
        action,
        modelName: "aqlan-local-nav-v2",
        summary: navTarget ? `Nav -> ${navTarget.href}` : "No authorized nav target",
      });
      return NextResponse.json(
        {
          assistantName: OFFICIAL_ASSISTANT_NAME,
          mode,
          action,
          navigationTarget: navTarget ?? undefined,
        },
        { headers: NO_STORE },
      );
    }

    if (action === "patient_search") {
      if (perms.blindEntryMode || (!perms.isOwner && !perms.permissions["ortho.data.read"])) {
        return NextResponse.json(
          { message: "البحث في سجلات حالات التقويم غير متاح في وضع الإدخال الأعمى أو بدون صلاحية القراءة." },
          { status: 403, headers: NO_STORE },
        );
      }
      const q = (body.query || "").trim();
      if (!q || q.length < 2) {
        return NextResponse.json({ mode, action, searchResults: [] }, { headers: NO_STORE });
      }
      const pool = getPool();
      const { rows } = await pool.query<{
        case_id: number;
        patient_id: number;
        full_name: string;
        file_number: string | null;
        phase: string;
        status: string;
        doctor_name: string | null;
      }>(
        `SELECT c.id AS case_id,
                c.patient_id,
                p.full_name,
                p.patient_number AS file_number,
                c.phase,
                c.status,
                pr.name AS doctor_name
         FROM ortho_cases c
         JOIN patients p ON p.id = c.patient_id
         LEFT JOIN parties pr ON pr.id = c.responsible_doctor_id
         WHERE p.full_name ILIKE $1
            OR COALESCE(p.patient_number, '') ILIKE $1
            OR CAST(c.id AS TEXT) = $2
         ORDER BY c.id DESC
         LIMIT 20`,
        [`%${q}%`, q.replace(/\D/g, "") || "-1"],
      );

      const authorizedResults: Array<{
        caseId: number;
        patientId: number;
        caseNumber: string;
        fullName: string;
        phase: string;
        status: string;
        href: string;
      }> = [];

      for (const r of rows) {
        if (!(await canAccessPatient(session, r.patient_id))) continue;
        const casePerms = await resolveSessionOrthoPermissions(session, {
          patientId: String(r.patient_id),
          caseId: String(r.case_id),
          caseNumber: r.file_number || `ORTHO-${r.case_id}`,
          doctorName: r.doctor_name ?? undefined,
        });
        if (!casePerms.isOwner && (!casePerms.permissions["ortho.data.read"] || casePerms.blindEntryMode)) {
          continue;
        }
        authorizedResults.push({
          caseId: r.case_id,
          patientId: r.patient_id,
          caseNumber: r.file_number || `ORTHO-${r.case_id}`,
          fullName: r.full_name,
          phase: r.phase,
          status: r.status,
          href: `/patients/${r.patient_id}?tab=ortho`,
        });
      }

      await logAqlanAiUsage({
        actorUsername: session.username,
        actorRole: session.role,
        mode,
        action,
        modelName: "aqlan-local-search-v2",
        summary: `Authorized search (${authorizedResults.length} matches)`,
      });

      return NextResponse.json(
        {
          assistantName: OFFICIAL_ASSISTANT_NAME,
          mode,
          action,
          searchResults: authorizedResults,
        },
        { headers: NO_STORE },
      );
    }

    if (
      action === "completeness_audit" ||
      action === "data_conflict_check" ||
      action === "report_draft_helper" ||
      action === "prepare_appointment_booking"
    ) {
      if (!Number.isInteger(numericCaseId) || numericCaseId <= 0) {
        return NextResponse.json({ message: "حدّد حالة التقويم أولًا لتنفيذ هذا الإجراء." }, { status: 400, headers: NO_STORE });
      }
      const data = await getHydratedOrthoWorkspace(numericCaseId);
      if (!data) return NextResponse.json({ message: "الحالة غير موجودة." }, { status: 404, headers: NO_STORE });
      if (!(await canAccessPatient(session, data.patient.id))) {
        return NextResponse.json({ message: "غير مصرّح لك بالوصول لهذه الحالة." }, { status: 403, headers: NO_STORE });
      }
      const casePerms = await resolveSessionOrthoPermissions(session, {
        patientId: String(data.patient.id),
        caseId: String(numericCaseId),
        caseNumber: data.workspace.caseNumber,
        doctorName: data.orthoCase.responsibleDoctorName ?? undefined,
      });
      const canReadClinical =
        casePerms.isOwner || (Boolean(casePerms.permissions["ortho.data.read"]) && !casePerms.blindEntryMode);

      if (action === "data_conflict_check") {
        if (!canReadClinical) {
          return NextResponse.json({ message: "لا تملك صلاحية قراءة السجل لفحص التعارض." }, { status: 403, headers: NO_STORE });
        }
        const conflictAudit = await detectWorkspaceDataConflicts(numericCaseId);
        await logAqlanAiUsage({
          actorUsername: session.username,
          actorRole: session.role,
          mode,
          action,
          modelName: "aqlan-local-conflict-v2",
          patientId: data.patient.id,
          caseId: numericCaseId,
          summary: `Conflicts=${conflictAudit.conflicts.length} (v${conflictAudit.version})`,
        });
        return NextResponse.json(
          {
            assistantName: OFFICIAL_ASSISTANT_NAME,
            mode,
            action,
            conflictAudit,
          },
          { headers: NO_STORE },
        );
      }

      if (action === "report_draft_helper") {
        const reportOutline = buildReportPresentationDraftHelper(data.workspace, canReadClinical);
        await logAqlanAiUsage({
          actorUsername: session.username,
          actorRole: session.role,
          mode,
          action,
          modelName: "aqlan-local-report-v2",
          patientId: data.patient.id,
          caseId: numericCaseId,
          summary: `Report draft outline (${data.workspace.caseNumber})`,
        });
        return NextResponse.json(
          {
            assistantName: OFFICIAL_ASSISTANT_NAME,
            mode,
            action,
            reportOutline,
          },
          { headers: NO_STORE },
        );
      }

      if (action === "prepare_appointment_booking") {
        const prop = body.bookingProposal;
        const scheduledDate = prop?.scheduledDate?.trim() || "";
        if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate)) {
          return NextResponse.json({ message: "تاريخ الموعد المقترح غير صالح (YYYY-MM-DD)." }, { status: 400, headers: NO_STORE });
        }
        const scheduledTime = prop?.scheduledTime && /^\d{2}:\d{2}$/.test(prop.scheduledTime) ? prop.scheduledTime : "10:00";
        const durationMinutes = Math.max(10, Math.min(180, Math.round(Number(prop?.durationMinutes) || 20)));
        const reason = (prop?.reason?.trim() || "شدّة ومتابعة تقويم أسنان").slice(0, 160);

        const payload = buildToolConfirmationPayload({
          userId: Number(session.userId) || 0,
          username: session.username,
          tool: "book_appointment",
          patientId: data.patient.id,
          params: {
            patientId: data.patient.id,
            scheduledDate,
            scheduledTime,
            durationMinutes,
            reason,
            orthoCaseId: numericCaseId,
          },
        });
        const offer = buildToolConfirmationOffer(payload, {
          title: "تأكيد حجز موعد متابعة تقويم",
          description: "يقترح المساعد الذكي الموعد التالي ولا يثبّته في جدول العيادة إلا بتأكيدك الصريح.",
          patientLabel: data.patient.fullName,
          fields: [
            { label: "المريض", value: data.patient.fullName },
            { label: "التاريخ", value: scheduledDate },
            { label: "الوقت", value: scheduledTime },
            { label: "المدة", value: `${durationMinutes} دقيقة` },
            { label: "السبب", value: reason },
          ],
        });

        await logAqlanAiUsage({
          actorUsername: session.username,
          actorRole: session.role,
          mode,
          action,
          modelName: "aqlan-local-booking-v2",
          patientId: data.patient.id,
          caseId: numericCaseId,
          summary: `Issued confirmation offer for ${scheduledDate} ${scheduledTime}`,
        });

        return NextResponse.json(
          {
            assistantName: OFFICIAL_ASSISTANT_NAME,
            mode,
            action,
            bookingConfirmation: {
              token: offer.token,
              expiresAt: new Date(offer.expiresAt).toISOString(),
              summaryAr: `عرض حجز موقّع للمريض ${data.patient.fullName} بتاريخ ${scheduledDate} الساعة ${scheduledTime} (${reason}) — بانتظار التأكيد الصريح.`,
              summaryEn: `Signed booking proposal for ${data.patient.fullName} on ${scheduledDate} at ${scheduledTime} (${reason}) — awaiting explicit confirmation.`,
              bookingHref: `/appointments?patientId=${data.patient.id}&date=${encodeURIComponent(scheduledDate)}`,
            },
          },
          { headers: NO_STORE },
        );
      }

      const report = buildLocalCompletenessAudit(data.workspace, canReadClinical, DEFAULT_REQUIRED_VIEWS_T0);
      await logAqlanAiUsage({
        actorUsername: session.username,
        actorRole: session.role,
        mode,
        action,
        modelName: "aqlan-local-rules-v2",
        patientId: data.patient.id,
        caseId: numericCaseId,
        summary: `Completeness score ${report.scorePct}%`,
      });
      return NextResponse.json(
        {
          assistantName: OFFICIAL_ASSISTANT_NAME,
          mode,
          action,
          report,
          externalAiEnabled: runtimeCfg.externalAiEnabled,
        },
        { headers: NO_STORE },
      );
    }

    if (
      !perms.isOwner &&
      session.role !== "admin" &&
      session.role !== "doctor" &&
      !perms.permissions["ortho.settings.manage"]
    ) {
      return NextResponse.json(
        { message: "لا تملك صلاحية استعراض ملخص العمليات الإدارية والاعتمادات المعلّقة." },
        { status: 403, headers: NO_STORE },
      );
    }

    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const summary = await computeLiveAdminTasksSummary(today);
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action: "admin_tasks",
      modelName: "aqlan-local-ops-v2",
      summary: `Visits=${summary.todayVisitsTotal}, PendingDiag=${summary.pendingDiagnosisApprovals}`,
    });
    return NextResponse.json(
      {
        assistantName: OFFICIAL_ASSISTANT_NAME,
        mode,
        action: "admin_tasks",
        summary,
        externalAiEnabled: runtimeCfg.externalAiEnabled,
      },
      { headers: NO_STORE },
    );
  }

  if (!runtimeCfg.externalAiEnabled) {
    return NextResponse.json(
      {
        message:
          language === "ar"
            ? "الذكاء الاصطناعي السحابي الخارجي معطّل افتراضيًا لحماية خصوصية المرضى. استخدم الوضع المحلي المجاني (AQLAN AI Assistant — عقلان المساعد الذكي) أو فعّل AQLAN_EXTERNAL_AI_ENABLED=true."
            : "External cloud AI is disabled by default for patient privacy. Use local deterministic mode or enable AQLAN_EXTERNAL_AI_ENABLED=true.",
      },
      { status: 403, headers: NO_STORE },
    );
  }

  const query = (body.query || "").trim();
  if (!query || query.length > 1500) {
    return NextResponse.json({ message: "السؤال التعليمي مطلوب (بحد أقصى 1500 حرف)." }, { status: 400, headers: NO_STORE });
  }

  const patientsRes = await getPool().query<{
    full_name: string | null;
    phone: string | null;
    file_number: string | null;
  }>(`SELECT full_name, phone, patient_number AS file_number FROM patients ORDER BY id DESC LIMIT 500`);
  const knownIdentifiers: string[] = [];
  for (const p of patientsRes.rows) {
    if (p.full_name && p.full_name.trim().length >= 4) knownIdentifiers.push(p.full_name.trim());
    if (p.phone && p.phone.trim().length >= 6) knownIdentifiers.push(p.phone.trim());
    if (p.file_number && p.file_number.trim().length >= 4) knownIdentifiers.push(p.file_number.trim());
  }

  const phiScan = detectClinicalPhiInPrompt(query, knownIdentifiers);
  if (phiScan.blocked) {
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action: "general_education",
      modelName: "phi-firewall",
      phiBlocked: true,
      status: "blocked_phi",
      summary: phiScan.reasonEn,
    });
    return NextResponse.json(
      { message: language === "ar" ? phiScan.reasonAr : phiScan.reasonEn },
      { status: 400, headers: NO_STORE },
    );
  }

  const systemPrompt = [
    "You are AQLAN AI Assistant (عقلان المساعد الذكي), an educational orthodontic reference assistant for licensed clinicians.",
    `Answer in ${language === "ar" ? "clear clinical Arabic with standard orthodontic English terms where helpful" : "clear clinical English"}.`,
    "Provide general evidence-based orthodontic educational guidance only (never diagnose a specific patient or accept patient-identifiable data).",
  ].join(" ");

  const chatRes = await executeAiChatWithFallback({
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: query },
    ],
    maxTokens: 1200,
    temperature: 0.2,
  });

  if (!chatRes.ok) {
    await logAqlanAiUsage({
      actorUsername: session.username,
      actorRole: session.role,
      mode,
      action: "general_education",
      modelName: runtimeCfg.providerModel,
      status: "error",
      summary: (chatRes.error || "External provider error").slice(0, 120),
    });
    return NextResponse.json(
      {
        message:
          language === "ar"
            ? `تعذّر إتمام الاستعلام التعليمي الخارجي: ${chatRes.error || "فشل المزود"}`
            : `Failed to complete educational AI query: ${chatRes.error || "Provider failed"}`,
      },
      { status: 502, headers: NO_STORE },
    );
  }

  const answer = chatRes.content || "";
  const totalTokens = Math.ceil((query.length + answer.length) / 4);

  await logAqlanAiUsage({
    actorUsername: session.username,
    actorRole: session.role,
    mode,
    action: "general_education",
    modelName: chatRes.model || runtimeCfg.providerModel,
    estimatedTokens: totalTokens,
    billedCostUsd: null,
    estimatedCostUsd: 0,
    summary: query.slice(0, 120),
  });
  await recordAudit({
    action: "ortho.ai.aqlan_use",
    entity: "ortho_ai",
    entityId: "external_educational",
    details: { mode, model: chatRes.model, provider: chatRes.providerId, totalTokens },
    actor: session.username,
    actorRole: session.role,
  });

  return NextResponse.json(
    {
      assistantName: OFFICIAL_ASSISTANT_NAME,
      mode,
      action: "general_education",
      model: chatRes.model || runtimeCfg.providerModel,
      answer,
      estimatedTokens: totalTokens,
      billedCostUsd: null,
      estimatedCostUsd: 0,
    },
    { headers: NO_STORE },
  );
}
