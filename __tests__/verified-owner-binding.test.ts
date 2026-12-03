import { afterEach, describe, expect, it, vi } from "vitest";
import { readExplicitOwner } from "@/lib/verified-owner-binding";
import { resolveVerifiedOwnerBinding } from "@/lib/staff-access-server";
import type { DbClient } from "@/lib/db";

afterEach(() => vi.unstubAllEnvs());

describe("the trial preserves the deployed explicit owner contract", () => {
  it.each([null, "bootstrap:earliest_admin", "legacy"])("does not trust provenance %s or grant the first admin", async (provenance) => {
    vi.stubEnv("CLINIC_OWNER_USER_ID", "");
    const query = vi.fn().mockResolvedValue({ rows: provenance === null ? [] : [
      { owner_user_id: 23, binding_version: "v1", verified_by: provenance },
    ] });
    expect(await resolveVerifiedOwnerBinding({ query } as unknown as DbClient)).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0]![0]).toMatch(/^SELECT.*staff_owner_bindings/);
  });

  it("accepts the persisted verified identity and rejects invalid configured overrides", async () => {
    vi.stubEnv("CLINIC_OWNER_USER_ID", "");
    const query = vi.fn().mockResolvedValue({ rows: [
      { owner_user_id: 23, binding_version: "v1", verified_by: "operator:synthetic" },
    ] });
    expect(await readExplicitOwner({ query })).toEqual({ ownerUserId: 23, bindingVersion: "v1" });
    vi.stubEnv("CLINIC_OWNER_USER_ID", "23e0");
    expect(await readExplicitOwner({ query })).toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
  });
});
