"use client";

import { useSession } from "@/components/SessionProvider";
import UsersAndDoctorsPage from "@/app/settings/users/page";
import { StaffGovernanceWorkspace } from "@/components/staff/StaffGovernanceWorkspace";

export default function StaffAccessPage() {
  // Existing bookmarks open the same Settings panel, never a second studio.
  const session = useSession();
  return session?.canonical ? <UsersAndDoctorsPage /> : <StaffGovernanceWorkspace />;
}
