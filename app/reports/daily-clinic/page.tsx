import { notFound, redirect } from "next/navigation";
import { requireSession } from "@/lib/session";
import { admitCanonicalStaffSession, selectRequestStaffEnvelope } from "@/lib/staff-session-admission";
import { CLINIC_TIME_ZONE } from "@/lib/db";
import { getDailyClinicReportToday } from "@/lib/daily-clinic-report";
import { DailyClinicReportView } from "./DailyClinicReportView";

export const dynamic = "force-dynamic";

export default async function DailyClinicReportPage({ searchParams }: {
  searchParams: Promise<{ date?: string | string[] }>;
}) {
  // The existing view expects the complete clinic-wide report. A partial
  // canonical projection must not be sent to it just because a role says admin.
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") notFound();
  if (selected.kind === "canonical") {
    const staff = await admitCanonicalStaffSession(selected.handle).catch(() => null);
    if (staff?.isOwner !== true) notFound();
  } else {
    const session = await requireSession();
    if (!session) redirect("/login");
    if (session.role !== "admin") notFound();
  }

  const params = await searchParams;
  const today = getDailyClinicReportToday();
  // Invalid or repeated dates stay invalid; they must not silently become today.
  const initialDate = Array.isArray(params.date) ? "" : params.date ?? today;
  return <DailyClinicReportView initialDate={initialDate} clinicTimeZone={CLINIC_TIME_ZONE} />;
}
