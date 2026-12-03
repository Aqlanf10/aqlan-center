import { createHash } from "node:crypto";
import type { SessionPayload } from "./auth";
import type { DbPool } from "./db";
import {
  GovernanceError,
  insertAuditRowOn,
  runGovernanceReadSnapshot,
  withGovernanceTransaction,
} from "./staff-governance";

/**
 * Slice 88b — Owner-Only Case Responsibility Settings (`clinical.case-responsibility.change`).
 *
 * Owner Decision G4-7 (6648682456):
 * - Changing the responsible doctor of a clinical/orthodontic case is an **Owner-Only**
 *   operation (`actor.isOwner === true`). It CANNOT be delegated, and non-owner admins,
 *   doctors, or reception receive 403.
 * - Requires an explicit written reason (3–300 chars).
 * - Requires CAS `expectedSourceFingerprint` so stale edits fail with 409.
 * - Locks the patient row and case row `FOR UPDATE`, re-verifies owner authority AFTER locks,
 *   and records actor + previous doctor + new doctor + reason atomically in `audit_log`.
 */

export const CASE_RESPONSIBILITY_OWNER_OPERATION = "clinical.case-responsibility.change" as const;

export interface ResponsibleCaseSummary {
  caseKind: "ortho" | "specialty";
  caseId: number;
  title: string;
  status: string;
  responsibleDoctorId: number | null;
  responsibleDoctorName: string | null;
}

export interface DoctorOption {
  id: number;
  name: string;
}

export interface PatientResponsibilitySnapshot {
  patientId: number;
  patientName: string;
  operation: typeof CASE_RESPONSIBILITY_OWNER_OPERATION;
  sourceFingerprint: string;
  cases: ResponsibleCaseSummary[];
  doctors: DoctorOption[];
}

export function computeResponsibilityFingerprint(
  patientId: number,
  cases: readonly ResponsibleCaseSummary[],
): string {
  const canonical = cases
    .map((c) => `${c.caseKind}:${c.caseId}:${c.status}:${c.responsibleDoctorId ?? "null"}`)
    .sort()
    .join("|");
  return createHash("sha256")
    .update(`resp:${patientId}:${canonical}`)
    .digest("hex")
    .slice(0, 24);
}

export function validateResponsibilityReason(reason: unknown): string | null {
  if (typeof reason !== "string") return null;
  const trimmed = reason.trim();
  if (trimmed.length < 3 || trimmed.length > 300) return null;
  return trimmed;
}

async function queryPatientCasesAndDoctors(
  query: DbPool["query"],
  patientId: number,
): Promise<{
  patientName: string;
  cases: ResponsibleCaseSummary[];
  doctors: DoctorOption[];
} | null> {
  const patientRes = await query<{ id: number; full_name: string }>(
    `SELECT id, full_name FROM patients WHERE id = $1 LIMIT 1`,
    [patientId],
  );
  if (patientRes.rows.length === 0) return null;

  const [orthoRes, specialtyTableRes, doctorsRes] = await Promise.all([
    query<{
      id: number;
      status: string;
      appliance: string | null;
      responsible_doctor_id: number | null;
      doctor_name: string | null;
    }>(
      `SELECT oc.id, oc.status, oc.appliance, oc.responsible_doctor_id, p.name AS doctor_name
         FROM ortho_cases oc
         LEFT JOIN parties p ON p.id = oc.responsible_doctor_id
        WHERE oc.patient_id = $1
        ORDER BY oc.id ASC`,
      [patientId],
    ),
    query<{ reg: string | null }>(`SELECT to_regclass('public.specialty_cases')::text AS reg`),
    query<{ id: number; name: string }>(
      `SELECT id, name FROM parties WHERE kind = 'doctor' AND is_active = true ORDER BY name ASC, id ASC`,
    ),
  ]);

  const specialtyRes = specialtyTableRes.rows[0]?.reg
    ? await query<{
        id: number;
        status: string;
        title: string | null;
        specialty: string | null;
        responsible_doctor_id: number | null;
        doctor_name: string | null;
      }>(
        `SELECT sc.id, sc.status, sc.title, sc.specialty, sc.responsible_doctor_id, p.name AS doctor_name
           FROM specialty_cases sc
           LEFT JOIN parties p ON p.id = sc.responsible_doctor_id
          WHERE sc.patient_id = $1
          ORDER BY sc.id ASC`,
        [patientId],
      )
    : { rows: [] };

  const cases: ResponsibleCaseSummary[] = [
    ...orthoRes.rows.map((row) => ({
      caseKind: "ortho" as const,
      caseId: Number(row.id),
      title: row.appliance ? `حالة تقويم — ${row.appliance}` : `حالة تقويم #${row.id}`,
      status: String(row.status),
      responsibleDoctorId: row.responsible_doctor_id != null ? Number(row.responsible_doctor_id) : null,
      responsibleDoctorName: row.doctor_name ?? null,
    })),
    ...specialtyRes.rows.map((row) => ({
      caseKind: "specialty" as const,
      caseId: Number(row.id),
      title: row.title || row.specialty || `حالة تخصصية #${row.id}`,
      status: String(row.status),
      responsibleDoctorId: row.responsible_doctor_id != null ? Number(row.responsible_doctor_id) : null,
      responsibleDoctorName: row.doctor_name ?? null,
    })),
  ];

  return {
    patientName: patientRes.rows[0].full_name,
    cases,
    doctors: doctorsRes.rows.map((d) => ({ id: Number(d.id), name: d.name })),
  };
}

/**
 * Single-snapshot read of a patient's case responsibility settings (Verified Owner ONLY).
 */
export async function readPatientResponsibilitySettings(
  pool: DbPool,
  session: SessionPayload,
  patientId: number,
): Promise<PatientResponsibilitySnapshot> {
  return runGovernanceReadSnapshot(pool, session, async ({ client, actor }) => {
    if (!actor.isOwner) {
      throw new GovernanceError(
        403,
        "owner_only_operation",
        "إدارة الطبيب المسؤول عن الحالة محجوزة للمالك الموثّق وحده ولا تُفوَّض.",
      );
    }
    const loaded = await queryPatientCasesAndDoctors(client.query.bind(client), patientId);
    if (!loaded) {
      throw new GovernanceError(404, "not_found", "المريض غير موجود.");
    }
    return {
      patientId,
      patientName: loaded.patientName,
      operation: CASE_RESPONSIBILITY_OWNER_OPERATION,
      sourceFingerprint: computeResponsibilityFingerprint(patientId, loaded.cases),
      cases: loaded.cases,
      doctors: loaded.doctors,
    };
  });
}

export interface UpdateCaseResponsibilityInput {
  caseKind: "ortho" | "specialty";
  caseId: number;
  newDoctorId: number;
  reason: unknown;
  expectedSourceFingerprint: unknown;
}

/**
 * Changes the responsible doctor of a patient's case (Verified Owner ONLY).
 * Enforces row locks, post-lock owner check, CAS fingerprint, written reason, and atomic audit.
 */
export async function updatePatientCaseResponsibility(
  pool: DbPool,
  session: SessionPayload,
  patientId: number,
  input: UpdateCaseResponsibilityInput,
): Promise<PatientResponsibilitySnapshot> {
  const cleanReason = validateResponsibilityReason(input.reason);
  if (!cleanReason) {
    throw new GovernanceError(
      400,
      "reason_required",
      "اكتب سبب تغيير الطبيب المسؤول عن الحالة (من ٣ إلى ٣٠٠ حرف).",
    );
  }
  const expectedFp =
    typeof input.expectedSourceFingerprint === "string"
      ? input.expectedSourceFingerprint.trim()
      : "";
  if (!expectedFp) {
    throw new GovernanceError(
      409,
      "missing_source_fingerprint",
      "حدّث الصفحة قبل الحفظ؛ بصمة حالة المسؤولية مفقودة.",
    );
  }
  if (!Number.isInteger(input.caseId) || input.caseId <= 0) {
    throw new GovernanceError(400, "invalid_case_id", "رقم الحالة غير صالح.");
  }
  if (!Number.isInteger(input.newDoctorId) || input.newDoctorId <= 0) {
    throw new GovernanceError(400, "invalid_doctor_id", "اختر طبيبًا مسؤولًا صالحًا.");
  }

  return withGovernanceTransaction(pool, session, async (ctx) => {
    // 1. Lock patient row first (consistent lock hierarchy)
    const patientLock = await ctx.client.query<{ id: number; full_name: string }>(
      `SELECT id, full_name FROM patients WHERE id = $1 FOR UPDATE`,
      [patientId],
    );
    if (patientLock.rows.length === 0) {
      throw new GovernanceError(404, "not_found", "المريض غير موجود.");
    }

    // 2. Lock target case row
    if (input.caseKind === "ortho") {
      const caseLock = await ctx.client.query<{ id: number }>(
        `SELECT id FROM ortho_cases WHERE id = $1 AND patient_id = $2 FOR UPDATE`,
        [input.caseId, patientId],
      );
      if (caseLock.rows.length === 0) {
        throw new GovernanceError(404, "case_not_found", "الحالة المطلوبة غير موجودة لهذا المريض.");
      }
    } else {
      const caseLock = await ctx.client.query<{ id: number }>(
        `SELECT id FROM specialty_cases WHERE id = $1 AND patient_id = $2 FOR UPDATE`,
        [input.caseId, patientId],
      );
      if (caseLock.rows.length === 0) {
        throw new GovernanceError(404, "case_not_found", "الحالة المطلوبة غير موجودة لهذا المريض.");
      }
    }

    // 3. Re-verify Verified Owner authority AFTER acquiring locks
    const freshActor = await ctx.revalidateActor();
    if (!freshActor.isOwner) {
      throw new GovernanceError(
        403,
        "owner_only_operation",
        "تغيير الطبيب المسؤول عن الحالة محجوز للمالك الموثّق وحده ولا تُفوَّض.",
      );
    }

    // 4. Load current cases & verify CAS fingerprint
    const current = await queryPatientCasesAndDoctors(ctx.client.query.bind(ctx.client), patientId);
    if (!current) {
      throw new GovernanceError(404, "not_found", "المريض غير موجود.");
    }
    const currentFingerprint = computeResponsibilityFingerprint(patientId, current.cases);
    if (currentFingerprint !== expectedFp) {
      throw new GovernanceError(
        409,
        "responsibility_conflict",
        "تغيّرت مسؤولية حالات هذا المريض من جلسة أخرى؛ حدّث الصفحة وراجعها قبل الحفظ.",
        { currentFingerprint, cases: current.cases },
      );
    }

    const targetCase = current.cases.find(
      (c) => c.caseKind === input.caseKind && c.caseId === input.caseId,
    );
    if (!targetCase) {
      throw new GovernanceError(404, "case_not_found", "الحالة المطلوبة غير موجودة لهذا المريض.");
    }

    const newDoctor = current.doctors.find((d) => d.id === input.newDoctorId);
    if (!newDoctor) {
      throw new GovernanceError(400, "invalid_doctor_id", "الطبيب المختار غير نشط أو غير موجود.");
    }

    if (targetCase.responsibleDoctorId === newDoctor.id) {
      return {
        patientId,
        patientName: current.patientName,
        operation: CASE_RESPONSIBILITY_OWNER_OPERATION,
        sourceFingerprint: currentFingerprint,
        cases: current.cases,
        doctors: current.doctors,
      };
    }

    // 5. Apply update
    if (input.caseKind === "ortho") {
      await ctx.client.query(
        `UPDATE ortho_cases SET responsible_doctor_id = $2 WHERE id = $1 AND patient_id = $3`,
        [input.caseId, newDoctor.id, patientId],
      );
    } else {
      await ctx.client.query(
        `UPDATE specialty_cases SET responsible_doctor_id = $2 WHERE id = $1 AND patient_id = $3`,
        [input.caseId, newDoctor.id, patientId],
      );
    }

    // 6. Atomic audit recording actor, previous doctor, new doctor, and written reason
    await insertAuditRowOn(ctx.client, {
      action: "case.responsibility_change",
      entity: "patient",
      entityId: patientId,
      entityLabel: current.patientName,
      details: {
        العملية: CASE_RESPONSIBILITY_OWNER_OPERATION,
        نوع_الحالة: input.caseKind,
        رقم_الحالة: input.caseId,
        الطبيب_السابق_id: targetCase.responsibleDoctorId,
        الطبيب_السابق: targetCase.responsibleDoctorName ?? "غير محدد",
        الطبيب_الجديد_id: newDoctor.id,
        الطبيب_الجديد: newDoctor.name,
        السبب: cleanReason,
      },
      actor: freshActor.username,
      actorRole: freshActor.role,
    });

    const refreshed = await queryPatientCasesAndDoctors(ctx.client.query.bind(ctx.client), patientId);
    const nextCases = refreshed?.cases ?? current.cases;
    return {
      patientId,
      patientName: current.patientName,
      operation: CASE_RESPONSIBILITY_OWNER_OPERATION,
      sourceFingerprint: computeResponsibilityFingerprint(patientId, nextCases),
      cases: nextCases,
      doctors: refreshed?.doctors ?? current.doctors,
    };
  });
}
