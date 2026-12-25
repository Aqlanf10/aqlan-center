"use client";

import { Fragment } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "@/components/SessionProvider";
import { FinanceNavigation } from "@/components/FinanceNavigation";
import { CanonicalShifts } from "@/components/finance/CanonicalShifts";

/** The canonical shell admits /finance (shifts) and registered /finance/insurance* pages.
 * Never mount the legacy /finance page for a canonical session. */
export default function FinanceLayout({ children }: { children: React.ReactNode }) {
  const session = useSession();
  const pathname = usePathname();
  return session?.canonical === true && pathname === "/finance"
    ? <><FinanceNavigation currentHref="/finance" /><CanonicalShifts key={JSON.stringify([session.username, session.isOwner, session.patientScope, session.capabilities])} username={session.username} /></>
    : session?.canonical ? <Fragment key={JSON.stringify([pathname,session.username,session.role,session.isOwner,[...(session.capabilities??[])].sort(),session.patientScope,session.appointmentScope])}>{children}</Fragment> : children;
}
