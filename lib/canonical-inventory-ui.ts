/** The legacy inventory writers are intentionally refused in canonical mode.
 * These destinations use the admitted procurement/custody operation transports. */
export function canonicalInventoryDestinations(caps: readonly string[], owner: boolean, enabled: boolean) {
  const has=(cap:string)=>owner||caps.includes(cap);
  if (!enabled) return [];
  return [
    ...(has("inventory.requests.view") ? [{href:"/inventory/procurement",label:"طلبات شراء المواد"}] : []),
    ...(has("inventory.requests.approve") ? [{href:"/inventory/procurement/review",label:"اعتماد طلبات الشراء"}] : []),
    ...(has("inventory.orders.view") ? [{href:"/inventory/procurement/operations",label:"أوامر الشراء والاستلام والموردون"}] : []),
    ...(has("inventory.custody.view") ? [{href:"/inventory/custody",label:"العُهد والصرف والجرد والتسويات"}] : []),
    ...(has("inventory.references.view") ? [{href:"/inventory/procurement/setup",label:"تهيئة المواد والمواقع"}] : []),
  ];
}
