import { NextResponse } from "next/server";
import { getExpenseAttachment } from "@/lib/db";
import { readFileByKey } from "@/lib/files";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const gate = await requireLiveGovernanceAccess({
    anyOf: ["finance.expenses.view", "finance.expenses.create", "reports.financial.view"],
    forbiddenMessage: "لا تملك صلاحية الوصول إلى سندات الصرف.",
  });
  if (!gate.ok) return gate.response;
  const { id: rawId } = await context.params;
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    return jsonNoStore({ message: "رقم المرفق غير صالح." }, 400);
  }
  try {
    const found = await getExpenseAttachment(id);
    if (!found) return jsonNoStore({ message: "المرفق غير موجود." }, 404);
    const bytes = await readFileByKey(found.storageKey);
    if (!bytes) {
      return jsonNoStore(
        { message: "وصف المرفق موجود وملفّه مفقود من التخزين. راجع القرص الملحق." },
        410,
      );
    }
    const download = new URL(request.url).searchParams.get("download") === "1";
    const name = encodeURIComponent(found.attachment.title);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": found.attachment.mimeType,
        "Content-Length": String(bytes.length),
        "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${name}`,
        ...NO_STORE_HEADERS,
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ message: "تعذّر فتح المرفق." }, { status: 500 });
  }
}
