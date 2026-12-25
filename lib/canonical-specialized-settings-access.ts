/** Exact established M2 admission for native specialized settings screens.
 * These are client/navigation projections only; API writers prove authority.
 * Blind material-rate writes through the approved operational endpoint remain
 * independent of cost read authority. The screen cannot show them without
 * both read grants. Policy activation is a separate finance setting. */
export function canonicalSpecializedSettingsAccess(capabilities: readonly string[]|undefined, owner: boolean|undefined) {
  const has=(grant:string)=>owner===true||capabilities?.includes(grant)===true;
  const appointmentRead=has("settings.view");
  const materialRead=appointmentRead&&has("finance.cost-prices.view");
  return {appointmentRead,appointmentEdit:appointmentRead&&has("settings.operational.edit"),
    materialRead,materialRateEdit:materialRead&&has("settings.operational.edit"),
    materialPolicyEdit:materialRead&&has("settings.finance.edit")};
}
