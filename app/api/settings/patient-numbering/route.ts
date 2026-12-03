import { NextResponse } from "next/server";
import { requireSession } from "@/lib/session";
import { selectRequestStaffEnvelope } from "@/lib/staff-session-admission";
import { NO_STORE } from "@/lib/canonical-patient-http";
import {
  canonicalSettingsPatientNumberingGet,
  canonicalSettingsPatientNumberingPatch,
} from "@/lib/canonical-settings-users";
export const dynamic = "force-dynamic";
export async function GET() {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return NextResponse.json({message: "سجّل الدخول من جديد."}, {status: 401, headers: NO_STORE});
  if (selected.kind === "canonical") return canonicalSettingsPatientNumberingGet(selected.handle);
  return legacyPolicyRefusal();
}
async function legacyPolicyRefusal() {
  const session = await requireSession();
  return NextResponse.json({ message: session ? "إعداد الترقيم محصور بالمالك المحمي." : "سجّل الدخول من جديد." }, {
    status: session ? 403 : 401, headers: NO_STORE,
  });
}
export async function PATCH(request: Request) {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return NextResponse.json({message: "سجّل الدخول من جديد."}, {status: 401, headers: NO_STORE});
  if (selected.kind === "canonical") return canonicalSettingsPatientNumberingPatch(request, selected.handle);
  return legacyPolicyRefusal();
}
