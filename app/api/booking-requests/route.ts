import { NextResponse } from "next/server";
import { listBookingRequests } from "@/lib/db";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({ legacyRoleBoundary: ["admin", "reception"],
    anyOf: ["appointments.create", "appointments.edit"],
    forbiddenMessage: "عرض طلبات الحجز ليس من صلاحيتك.",
  });
  if (!guard.ok) return guard.response;
  const status = new URL(request.url).searchParams.get("status") ?? "new";
  if (status !== "new" && status !== "confirmed" && status !== "rejected") {
    return NextResponse.json({ message: "حالة غير معروفة." }, { status: 400, headers: NO_STORE_HEADERS });
  }
  try {
    return NextResponse.json(await listBookingRequests(status), { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل الطلبات." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
