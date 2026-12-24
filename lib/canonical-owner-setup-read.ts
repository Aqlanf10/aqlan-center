import "server-only";
import { runCanonicalReadSnapshot } from "./canonical-read-snapshot";
import type { VerifiedDurableSession } from "./staff-durable-session";

/** Sealed owner setup is a read-only screen, not another proof issuer. */
export function readCanonicalOwnerSetupStatus(handle: VerifiedDurableSession) {
  return runCanonicalReadSnapshot(handle, "settings.view", async (_q, scope) => {
    if (!scope.ownerMay("settings.security.change")) throw new Error("STAFF_OPERATION_CAPABILITY_DENIED");
    return {
      entryMode: "canonical" as const, ownerBound: true, currentUserIsOwner: true,
      currentUserEligible: false, hasPendingChallengeForCurrentUser: false, pendingChallengeExpiresAt: null,
      environmentLabel: "الهوية الموحّدة المختومة",
      ownerSummary: { username: scope.username, bindingVersion: "canonical", verifiedBy: "staff_authority_control" },
    };
  }, { errorPrefix: "STAFF_READ_OWNER_SETUP", maxBytes: 2048 });
}
