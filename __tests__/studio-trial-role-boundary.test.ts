import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ session: vi.fn(), live: vi.fn() }));
vi.mock("@/lib/session", () => ({ requireSession: mocks.session }));
vi.mock("@/lib/staff-access-server", () => ({ resolveLiveStaffAccess: mocks.live }));
import { requireLiveGovernanceAccess } from "@/lib/staff-governance";

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue({ userId: 5, username: "synthetic" });
});

it.each([
  ["doctor", true, 403],
  ["reception", false, 403],
  ["reception", true, 200],
  ["admin", true, 200],
] as const)("combines the route's established role boundary and current grant for %s (%s)", async (role, grant, status) => {
  mocks.live.mockResolvedValue({ role, isActive: true, isOwner: false, effective: { "appointments.create": grant } });
  const gate = await requireLiveGovernanceAccess({
    legacyRoleBoundary: ["admin", "reception"], anyOf: ["appointments.create"],
  });
  expect(gate.ok ? 200 : gate.response.status).toBe(status);
  if (!gate.ok) expect(gate.response.headers.get("cache-control")).toBe("private, no-store");
});
