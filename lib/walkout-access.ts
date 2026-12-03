import type { SessionPayload } from "./auth";
import { canAccessPatient } from "./patient-access";
import { canHandleMoney } from "./roles";
import { resolveLiveStaffAccess } from "./staff-access-server";

/**
 * (CHAIR-1 Slice 5 / Slice 89) من يرى ملخّص المغادرة — وفيه أسعارٌ وسندات ورصيد.
 *
 * الفحص وفق الصلاحيات الحيّة (`finance.invoices.view` أو `finance.patient_balance.view`)
 * ونطاق المريض على الخادم، مع الحفاظ على استبعاد الكاشير من شاشة المغادرة السريرية.
 */
export async function canSeeWalkout(session: SessionPayload, patientId: number | null): Promise<boolean> {
  const liveAccess = await resolveLiveStaffAccess(session).catch(() => null);
  if (liveAccess) {
    if (!liveAccess.isActive) return false;
    if (liveAccess.isOwner) return true;
    if (session.role === "cashier") return false;
    const hasFinanceCapability = Boolean(
      liveAccess.effective["finance.invoices.view"] ||
      liveAccess.effective["finance.patient_balance.view"],
    );
    if (session.role === "doctor") {
      if (patientId === null) return false;
      if (hasFinanceCapability && (await canAccessPatient(session, patientId))) return true;
      return canAccessPatient(session, patientId, "canViewPatientPayments");
    }
    if (!hasFinanceCapability) return false;
    if (patientId === null) return liveAccess.patientScope === "all";
    if (liveAccess.patientScope === "none") return false;
    if (liveAccess.patientScope === "own") return canAccessPatient(session, patientId);
    return true;
  }

  if (canHandleMoney(session.role) && session.role !== "cashier") return true;
  if (session.role !== "doctor" || patientId === null) return false;
  return canAccessPatient(session, patientId, "canViewPatientPayments");
}
