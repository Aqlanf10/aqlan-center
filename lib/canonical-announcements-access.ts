/** Projection of M2 slice 104; server admits each command independently. */
export function canonicalAnnouncementsAccess(grants?: readonly string[], owner?: boolean) {
  const has = (key: string) => owner === true || grants?.includes(key) === true;
  const read = has("settings.view");
  return {read, write: read && has("settings.operational.edit")};
}
