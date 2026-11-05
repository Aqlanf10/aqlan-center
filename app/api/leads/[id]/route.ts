import { NextResponse } from "next/server";
import { recordAudit, updateLead, type LeadStatus } from "@/lib/db";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
const STATUSES: LeadStatus[] = ["new","contacted","qualified","converted","discarded"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
function canManage(role: string): boolean { return role === "admin" || role === "reception"; }

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  if (!canManage(session.role)) return NextResponse.json({ message: "العملاء المحتملون للاستقبال والإدارة." }, { status: 403 });
  const { id } = await context.params;
  const leadId = Number(id);
  if (!Number.isInteger(leadId) || leadId <= 0) return NextResponse.json({ message: "رقم السجل غير صالح." }, { status: 400 });
  let body: unknown;
  try { body = await request.json(); } catch { return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 }); }
  const source = (body ?? {}) as Record<string, unknown>;
  const status = source.status === undefined ? undefined
    : STATUSES.includes(source.status as LeadStatus) ? source.status as LeadStatus : null;
  if (status === null) return NextResponse.json({ message: "الحالة غير صالحة." }, { status: 400 });
  const note = source.note === undefined ? undefined : source.note === null ? null : String(source.note).trim().slice(0,1200) || null;
  const nextFollowUp = source.nextFollowUp === undefined ? undefined
    : source.nextFollowUp === null || source.nextFollowUp === "" ? null : String(source.nextFollowUp);
  if (nextFollowUp && !DATE_PATTERN.test(nextFollowUp)) return NextResponse.json({ message: "تاريخ المتابعة غير صالح." }, { status: 400 });
  const patientId = source.patientId === undefined ? undefined
    : source.patientId === null || source.patientId === "" ? null : Number(source.patientId);
  if (patientId !== undefined && patientId !== null && (!Number.isInteger(patientId) || patientId <= 0)) {
    return NextResponse.json({ message: "المريض المرتبط غير صالح." }, { status: 400 });
  }
  try {
    const lead = await updateLead({ id: leadId, status: status ?? undefined, note, nextFollowUp, patientId });
    if (!lead) return NextResponse.json({ message: "السجل غير موجود." }, { status: 404 });
    await recordAudit({
      action: "lead.update", entity: "leads", entityId: lead.id, entityLabel: lead.fullName,
      details: { الحالة: lead.status, "متابعة قادمة": lead.nextFollowUp, المريض: lead.patientName },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(lead);
  } catch {
    return NextResponse.json({ message: "تعذّر تحديث السجل." }, { status: 500 });
  }
}
