import type { OperationalLane } from "./leadership-operations";
export function canonicalLeadershipAccess(actor:{role:string;isOwner?:boolean;capabilities?:readonly string[];patientScope?:string;appointmentScope?:string}) {
  const owner=actor.isOwner===true, has=(grant:string)=>owner||actor.capabilities?.includes(grant)===true;
  const wholePatient=owner||actor.patientScope==="all", wholeAppointment=owner||actor.appointmentScope==="all";
  const profit=has("finance.profits.view");
  const day=profit&&wholePatient&&wholeAppointment;
  const appointmentReview=profit&&wholePatient&&wholeAppointment;
  const referralReview=profit&&wholePatient&&has("clinical.referrals.manage");
  const lanes:OperationalLane[]=appointmentReview&&referralReview?["all","reception","doctor"]:appointmentReview?["reception"]:referralReview?["doctor"]:[];
  const lab=wholePatient&&has("clinical.lab.view");
  const tasks=profit&&has("tasks.use")&&has("hr.directory.view");
  const attendance=day&&has("hr.attendance.record");
  const inventory=has("inventory.references.view");
  const finance=owner||actor.role!=="reception"&&has("reports.financial.view");
  const canExpenses=finance&&(has("finance.expenses.view")||profit);
  const canPayables=finance&&(has("finance.suppliers.view")||profit);
  const canExport=finance&&canExpenses&&canPayables&&(has("reports.export")||has("finance.export"));
  return {owner,day,lanes,lab,tasks,attendance,inventory,finance,canExport};
}
