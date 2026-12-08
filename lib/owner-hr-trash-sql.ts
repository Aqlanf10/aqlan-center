export const OWNER_HR_TRASH_SETTING_KEY = "owner_hr_trash_bin_v1";
export const OWNER_HR_TRASH_RETENTION_DAYS = 30;

export function sqlExcludeTrashedHrStaff(
  staffIdExpr = "hr_staff.id",
  schema = "public",
): string {
  return `NOT EXISTS (
    SELECT 1
      FROM ${schema}.hr_settings hst,
           jsonb_array_elements(COALESCE(hst.value->'items', '[]'::jsonb)) item
     WHERE hst.key = '${OWNER_HR_TRASH_SETTING_KEY}'
       AND item->>'restoredAt' IS NULL
       AND item->>'entityKind' = 'hr_staff'
       AND (item->>'entityId')::int = ${staffIdExpr}
  )`;
}

export function sqlExcludeTrashedHrContract(
  contractIdExpr = "c.id",
  schema = "public",
): string {
  return `NOT EXISTS (
    SELECT 1
      FROM ${schema}.hr_settings hst,
           jsonb_array_elements(COALESCE(hst.value->'items', '[]'::jsonb)) item
     WHERE hst.key = '${OWNER_HR_TRASH_SETTING_KEY}'
       AND item->>'restoredAt' IS NULL
       AND item->>'entityKind' = 'hr_contract'
       AND (item->>'entityId')::int = ${contractIdExpr}
  )`;
}
