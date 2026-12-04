import "server-only";
import { getPool, insertAuditRow, patientInDoctorScopeWith, printCountWith, type DbClient } from "./db";
import type { SessionPayload } from "./auth";
import type { VerifiedDurableSession } from "./staff-durable-session";
import { canHandleMoney, canViewMoney } from "./roles";
import { revalidateSessionInTransaction } from "./session";
import { staffOperationIdentity, staffOperationPatientScope, withStaffOperation } from "./staff-operation-runtime";
import { withTransaction } from "./transactions";

async function lockReceipt(client: DbClient, id: number) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('receipt-print:' || $1::text,0))", [id]);
  const result = await client.query<{ patient_id: number }>("SELECT patient_id FROM payments WHERE id=$1 FOR SHARE", [id]);
  return result.rows[0];
}
async function logReceipt(client: DbClient, id: number, actor: Pick<SessionPayload, "username" | "role">) {
  const previous = await printCountWith(client, "receipt", id);
  await client.query("INSERT INTO document_prints(doc_type,doc_id,printed_by) VALUES('receipt',$1,$2)", [String(id), actor.username]);
  await insertAuditRow(client, { action: previous ? "document.reprint" : "document.print", entity: "receipt", entityId: id,
    details: { الطبعة_رقم: previous + 1 }, actor: actor.username, actorRole: actor.role });
  return { previous, reprint: previous > 0 };
}

export function registerCanonicalReceiptPrint(session: VerifiedDurableSession, id: number) {
  const action = "finance.payments.view";
  return withStaffOperation(getPool(), session, action, async (client, handle) => {
    const payment = await lockReceipt(client, id);
    const scope = await staffOperationPatientScope(client, handle, action);
    if (!payment || !(scope.kind === "all" || (scope.kind === "own"
      && await patientInDoctorScopeWith(client, scope.clinicianPartyId, payment.patient_id)))) return null;
    return logReceipt(client, id, await staffOperationIdentity(client, handle, action));
  });
}

export function registerLegacyReceiptPrint(session: SessionPayload, id: number) {
  return withTransaction(getPool(), async client => {
    const current = await revalidateSessionInTransaction(session, client);
    if (!current || !canHandleMoney(current.role) || !canViewMoney(current.role)) return null;
    if (!await lockReceipt(client, id)) return null;
    return logReceipt(client, id, current);
  });
}
