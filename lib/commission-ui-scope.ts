import type { SessionInfo } from "../components/SessionProvider";

/** Presentation identity only. The server independently proves each read. */
export function commissionReadIdentity(session: SessionInfo | null) {
  return JSON.stringify([
    session?.username ?? "", session?.role ?? "", session?.canonical === true,
    session?.isOwner === true, [...(session?.capabilities ?? [])].sort(),
    session?.patientScope ?? "none", session?.linkedClinician === true,
    session?.permissions ?? null,
  ]);
}
