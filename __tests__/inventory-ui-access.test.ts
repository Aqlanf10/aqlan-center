import {expect,it} from "vitest";
import {readFileSync} from "node:fs";
import {inventoryAction,inventoryCommandAllowed,inventoryCommandGrant,inventorySessionKey,inventoryWorkspaceCanWrite} from "../lib/inventory-ui-access";
it("preserves exact procurement command authority independent of staff label, and agrees with server map",()=>{
  const source=readFileSync("lib/inventory-domain/canonical-procurement-transport.ts","utf8");
  for(const [command,grant] of Object.entries(inventoryCommandGrant)){
    expect(source).toContain(`"${command}": "${grant}"`);
    expect(inventoryCommandAllowed({role:"admin",canonical:true,capabilities:[]},command)).toBe(false);
    expect(inventoryCommandAllowed({role:"accountant",canonical:true,capabilities:[grant]},command)).toBe(true);
  }
  expect(inventoryCommandAllowed({role:"admin",canonical:true,isOwner:true},"unknown.command")).toBe(false);
  expect(inventoryWorkspaceCanWrite({role:"accountant",canonical:true,capabilities:["inventory.orders.view"]},"operations")).toBe(false);
  expect(inventoryWorkspaceCanWrite({role:"assistant",canonical:true,capabilities:["inventory.receipts.post"]},"operations")).toBe(true);
  expect(inventoryCommandAllowed({role:"reception",canonical:true,capabilities:["inventory.requests.approve"]},"request.revise")).toBe(false);
  expect(inventoryAction({role:"doctor"},"inventory.custody.use")).toBe(true);
});
it("invalidates snapshots on scope-affecting grant or owner changes but not order-only refreshes",()=>{
 const s={username:"synthetic",role:"doctor",canonical:true,capabilities:["inventory.custody.view","inventory.costs.view"]};
 expect(inventorySessionKey({...s,capabilities:[...s.capabilities].reverse()})).toBe(inventorySessionKey(s));
 expect(inventorySessionKey({...s,capabilities:["inventory.custody.view"]})).not.toBe(inventorySessionKey(s));
 expect(inventorySessionKey({...s,isOwner:true})).not.toBe(inventorySessionKey(s));
 const bound={...s,userId:12,clinicianPartyId:44,linkedClinician:true,patientScope:"own",appointmentScope:"own"};
 expect(inventorySessionKey({...bound,userId:13})).not.toBe(inventorySessionKey(bound));
 expect(inventorySessionKey({...bound,clinicianPartyId:45})).not.toBe(inventorySessionKey(bound));
 expect(inventorySessionKey({...bound,linkedClinician:false})).not.toBe(inventorySessionKey(bound));
 expect(inventorySessionKey({...bound,patientScope:"all"})).not.toBe(inventorySessionKey(bound));
 expect(inventorySessionKey({...bound,appointmentScope:"all"})).not.toBe(inventorySessionKey(bound));
});
