import { NextResponse } from "next/server";
import { createLead, listLeads, recordAudit, type LeadStatus } from "@/lib/db";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
const STATUSES: LeadStatus[] = ["new","contacted","qualified","converted","discarded"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function canManage(role: string): boolean { return role === "admin" || role === "reception"; }

export async function GET(request: Request) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  if (!canManage(session.role)) return NextResponse.json({ message: "العملاء المحتملون للاستقبال والإدارة." }, { status: 403 });
  const raw = new URL(request.url).searchParams.get("status");
  const status = raw && STATUSES.includes(raw as LeadStatus) ? raw as LeadStatus : undefined;
  try { return NextResponse.json(await listLeads(status)); }
  catch { return NextResponse.json({ message: "تعذّر تحميل العملاء المحتملين." }, { status: 500 }); }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  if (!canManage(session.role)) return NextResponse.json({ message: "العملاء المحتملون للاستقبال والإدارة." }, { status: 403 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 }); }
  const source = (body ?? {}) as Record<string, unknown>;
  const fullName = typeof source.fullName === "string" ? source.fullName.trim() : "";
  if (fullName.length < 2 || fullName.length > 160) return NextResponse.json({ message: "اكتب اسم المستفسر." }, { status: 400 });
  const phone = typeof source.phone === "string" && source.phone.trim() ? source.phone.trim().slice(0, 40) : null;
  const sourceName = typeof source.source === "string" && source.source.trim() ? source.source.trim().slice(0, 80) : null;
  const interest = typeof source.interest === "string" && source.interest.trim() ? source.interest.trim().slice(0, 120) : null;
  const note = typeof source.note === "string" && source.note.trim() ? source.note.trim().slice(0, 1200) : null;
  const nextFollowUp = typeof source.nextFollowUp === "string" && source.nextFollowUp ? source.nextFollowUp : null;
  if (nextFollowUp && !DATE_PATTERN.test(nextFollowUp)) return NextResponse.json({ message: "تاريخ المتابعة غير صالح." }, { status: 400 });
  try {
    const lead = await createLead({ fullName, phone, source: sourceName, interest, note, nextFollowUp, createdBy: session.userId });
    await recordAudit({
      action: "lead.create", entity: "leads", entityId: lead.id, entityLabel: lead.fullName,
      details: { المصدر: lead.source, الاهتمام: lead.interest }, actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(lead, { status: 201 });
  } catch {
    return NextResponse.json({ message: "تعذّر إضافة المستفسر." }, { status: 500 });
  }
}
