"use client";

import { StaffGovernanceWorkspace } from "@/components/staff/StaffGovernanceWorkspace";
import { useSession } from "@/components/SessionProvider";
import UsersAndDoctorsPage from "@/app/settings/users/page";

export default function StaffAccessPage() {
  const session = useSession();
  // The old canonical bookmark opens the same familiar settings panel, not a second workspace.
  return session?.canonical ? <UsersAndDoctorsPage /> : <StaffGovernanceWorkspace />;
}
