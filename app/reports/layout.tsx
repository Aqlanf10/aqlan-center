"use client";
import { Fragment, type ReactNode } from "react";
import { useSession } from "@/components/SessionProvider";

/** Retire every report result and pending request on a canonical access change. */
export default function ReportsLayout({children}:{children:ReactNode}) {
  const session=useSession();
  const key=session?.canonical ? JSON.stringify([session.username,session.role,session.isOwner,[...(session.capabilities??[])].sort(),session.patientScope,session.appointmentScope]) : "legacy";
  return <Fragment key={key}>{children}</Fragment>;
}
