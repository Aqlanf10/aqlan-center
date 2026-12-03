import { NextResponse } from "next/server";
import {
  CLINIC_TIME_ZONE, chairReadinessSettings, doctorOwnsPatient, findUserByUsername,
  listTodayVisitReadinessFacts, patientDuesByCurrency, patientVisitReadinessFacts,
  type VisitReadinessFacts,
} from "@/lib/db";
import { balanceLines, chairStepper, deriveReadiness, type BalanceLine } from "@/lib/chair-readiness";
import { canAccessPatient } from "@/lib/patient-access";
import { clinicDateString } from "@/lib/schedule";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["visits.view", "clinical.record.view"],
    forbiddenMessage: "جاهزية الكرسي تتطلب صلاحية عرض الزيارات أو السجل السريري.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  const rawPatientId = new URL(request.url).searchParams.get("patientId");
  const patientId = rawPatientId === null ? null : Number(rawPatientId);
  if (patientId !== null && (!Number.isInteger(patientId) || patientId <= 0)) {
    return NextResponse.json({ message: "رقم الملف غير صالح." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  if (patientId !== null && !(await canAccessPatient(session, patientId))) {
    return NextResponse.json({ message: "هذا الملف ليس من مرضاك." }, { status: 403, headers: NO_STORE_HEADERS });
  }

  try {
    const doctor = session.role === "doctor" ? await findUserByUsername(session.username) : null;
    if (session.role === "doctor" && (!doctor || !doctor.isActive)) {
      return NextResponse.json({ message: "غير مصرّح لك." }, { status: 403, headers: NO_STORE_HEADERS });
    }
    const seesAllPatients = actor.isOwner || actor.patientScope === "all";
    const canSeeBalances = actor.isOwner || actor.effective["finance.patient_balance.view"] === true;
    const doctorPartyId = actor.clinicianPartyId ?? doctor?.partyId ?? null;
    const ownership = new Map<number, boolean>();
    const mayOpen = async (id: number | null): Promise<boolean> => {
      if (id === null || seesAllPatients) return true;
      if (actor.patientScope === "none" || !doctorPartyId) return false;
      if (!ownership.has(id)) ownership.set(id, await doctorOwnsPatient(doctorPartyId, id).catch(() => false));
      return ownership.get(id) === true;
    };

    const settings = await chairReadinessSettings();
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const facts: VisitReadinessFacts[] = patientId !== null
      ? [await patientVisitReadinessFacts(patientId)].filter((row): row is VisitReadinessFacts => row !== null)
      : await listTodayVisitReadinessFacts();

    const visible = new Map<number, boolean>();
    for (const row of facts) visible.set(row.visitId, await mayOpen(row.patientId));
    const moneyFor = (row: VisitReadinessFacts) =>
      row.patientId !== null && visible.get(row.visitId) === true && canSeeBalances;
    const dues = await patientDuesByCurrency(
      facts.filter(moneyFor).map((row) => row.patientId as number),
    );

    const items = facts.map((row) => {
      const open = visible.get(row.visitId) === true;
      const checklist = open ? deriveReadiness(row, settings.reviewMonths, today) : null;
      const balances: BalanceLine[] | null = moneyFor(row)
        ? balanceLines(dues.get(row.patientId as number) ?? [], settings.balanceThresholds)
        : null;
      return {
        visitId: row.visitId,
        patientId: row.patientId,
        status: row.status,
        chair: row.chair,
        arrivedAt: row.arrivedAt,
        seatedAt: row.seatedAt,
        signedAt: row.signedAt,
        cleared: row.clearedAt ? { at: row.clearedAt, by: row.clearedBy } : null,
        checklist: checklist?.items ?? null,
        attention: checklist?.attention ?? null,
        alerts: checklist?.alerts ?? null,
        historyAlerts: checklist?.historyAlerts ?? null,
        editableAlert: open ? row.medicalAlert : null,
        balances,
        ...(patientId !== null ? { stepper: stepperFor(row, balances) } : {}),
      };
    });

    return NextResponse.json(
      {
        requireClearance: settings.requireClearance,
        ...(patientId !== null ? { visit: items[0] ?? null } : { items }),
      },
      { headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل جاهزية الكرسي." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}

/**
 * مراحل الرحلة للقمرة. «دفع» حقيقةٌ مالية: تُعرض لمن يرى الرصيد وحده، وتُقرأ من المستحق بعملة فاتورة
 * الزيارة (FIFO الكانوني) أو من التأجيل الصريح.
 */
function stepperFor(row: VisitReadinessFacts, balances: BalanceLine[] | null) {
  const due = balances === null || row.invoiceCurrency === null
    ? null
    : balances.find((line) => line.currency === row.invoiceCurrency)?.dueMinor ?? 0;
  const stepper = chairStepper({
    status: row.status,
    clearedAt: row.clearedAt,
    seatedAt: row.seatedAt,
    signedAt: row.signedAt,
    invoiceNetMinor: row.invoiceNetMinor,
    dueInInvoiceCurrencyMinor: due,
    deferred: row.deferred,
  });
  if (balances !== null) return stepper;
  const steps = stepper.steps.filter((step) => step.key !== "paid");
  return { steps, current: steps.find((step) => !step.done)?.key ?? null };
}
