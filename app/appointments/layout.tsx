"use client";

import { Fragment } from "react";
import { useSession } from "@/components/SessionProvider";

// A different grant set is a new lifetime: retire all previous rows, forms and drafts.
export default function AppointmentsLayout({ children }: { children: React.ReactNode }) {
  const session = useSession();
  if (!session) return null;
  if (!session.canonical) return children;
  if (!session.isOwner && session.appointmentScope !== "all" && session.appointmentScope !== "own") {
    return <p role="alert">لا تملك صلاحية عرض جدول المواعيد.</p>;
  }
  const scope = JSON.stringify([session.username, session.isOwner, session.appointmentScope, session.patientScope, session.capabilities]);
  return <Fragment key={scope}>{children}</Fragment>;
}
