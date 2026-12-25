/** Browser-safe presentation helper for inventory screens. It only decides which
 * controls to SHOW; every read and command is re-admitted server-side by its exact
 * capability (canonical) or role policy (legacy). Never a grant. */
import type { StaffCapability } from "./staff-capability-catalogue";

export interface InventoryUiSession {
  readonly role?: string;
  readonly username?: string;
  readonly userId?: number;
  readonly id?: number;
  readonly clinicianPartyId?: number | null;
  readonly linkedClinician?: boolean;
  readonly patientScope?: string;
  readonly appointmentScope?: string;
  readonly canonical?: boolean;
  readonly isOwner?: boolean;
  readonly capabilities?: readonly string[];
}
/** Canonical: the owner or any listed current grant. Legacy: the administrator role. */
export function inventoryCan(session: InventoryUiSession | null | undefined, ...anyOf: readonly StaffCapability[]): boolean {
  if (!session) return false;
  if (session.canonical === true) return session.isOwner === true || anyOf.some(capability => session.capabilities?.includes(capability) === true);
  return session.role === "admin";
}

/** A change of any effective grant invalidates the mounted data/command projections.
 * Equivalent grant ordering does not reload a workspace. */
export const inventorySessionKey=(s:InventoryUiSession|null|undefined)=>JSON.stringify([s?.username,s?.userId??s?.id,s?.role,s?.canonical===true,s?.isOwner===true,s?.clinicianPartyId,s?.linkedClinician,s?.patientScope,s?.appointmentScope,[...(s?.capabilities??[])].sort()]);
/** Only canonical presentation/transport gates change; legacy flows retain their previous role rules. */
export const inventoryAction=(s:InventoryUiSession|null|undefined,capability:StaffCapability)=>!!s&&(s.canonical!==true||inventoryCan(s,capability));
export const inventoryCommandGrant=Object.freeze({
 "request.submit":"inventory.requests.create","request.revise":"inventory.requests.create","request.approve":"inventory.requests.approve",
 "order.issue":"inventory.orders.manage","order.amend":"inventory.orders.manage","receipt.post":"inventory.receipts.post","quarantine.resolve":"inventory.quarantine.resolve","invoice.match":"inventory.supplier-invoices.record",
 "custody.dispatch":"inventory.custody.dispatch","custody.acknowledge":"inventory.custody.acknowledge","custody.consume":"inventory.custody.use","custody.return_to_store":"inventory.custody.use",
 "custody.stocktake":"inventory.custody.stocktake","custody.close_package":"inventory.custody.stocktake","custody.approve_waste":"inventory.custody.approve-waste",
 "custody.propose_settlement":"inventory.custody.settlement.propose","custody.object_settlement":"inventory.custody.settlement.object","legacy.reconcile":"inventory.reconcile",
} as const satisfies Record<string,StaffCapability>);
export const inventoryCommandAllowed=(s:InventoryUiSession|null|undefined,command:unknown)=>typeof command==="string"&&Object.hasOwn(inventoryCommandGrant,command)&&inventoryAction(s,inventoryCommandGrant[command as keyof typeof inventoryCommandGrant]);
const workspaceCommands={
 requests:["request.submit"],
 administration:["request.revise","request.approve"],
 operations:["order.issue","order.amend","receipt.post","quarantine.resolve","invoice.match"],
 custody:["custody.dispatch","custody.acknowledge","custody.consume","custody.return_to_store","custody.stocktake","custody.close_package","custody.approve_waste","custody.propose_settlement","custody.object_settlement","legacy.reconcile"],
} as const;
export const inventoryWorkspaceCanWrite=(s:InventoryUiSession|null|undefined,workspace:keyof typeof workspaceCommands)=>workspaceCommands[workspace].some(c=>inventoryCommandAllowed(s,c));
