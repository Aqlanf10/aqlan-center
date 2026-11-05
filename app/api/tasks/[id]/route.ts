import { NextResponse } from "next/server";
import {
  activeStaffDirectory,
  listStaffTasks,
  recordAudit,
  updateStaffTask,
  type StaffTaskPriority,
  type StaffTaskStatus,
} from "@/lib/db";
import { isAdmin } from "@/lib/roles";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";
const STATUSES: StaffTaskStatus[] = ["todo","in_progress","done","cancelled"];
const PRIORITIES: StaffTaskPriority[] = ["low","normal","high","urgent"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await requireSession();
  if (!session) return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  const { id } = await context.params;
  const taskId = Number(id);
  if (!Number.isInteger(taskId) || taskId <= 0) return NextResponse.json({ message: "رقم المهمة غير صالح." }, { status: 400 });

  const current = (await listStaffTasks()).find((task) => task.id === taskId);
  if (!current) return NextResponse.json({ message: "المهمة غير موجودة." }, { status: 404 });
  const manager = isAdmin(session.role) || current.createdBy === session.userId;
  const assignee = current.assignedTo === session.userId;
  if (!manager && !assignee) {
    return NextResponse.json({ message: "هذه المهمة ليست مكلّفة لك." }, { status: 403 });
  }

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;

  // المكلّف يحدّث سير العمل فقط. إعادة الإسناد أو تغيير الأولوية/الموعد/التفاصيل
  // قرارُ منشئ المهمة أو المدير؛ وإلا يستطيع أي مكلّف إعادة كتابة التكليف الذي وصله.
  if (!manager && (
    source.priority !== undefined ||
    source.assignedTo !== undefined ||
    source.dueDate !== undefined ||
    source.details !== undefined
  )) {
    return NextResponse.json({ message: "يمكنك تحديث حالة المهمة فقط؛ تعديل التكليف لمنشئها أو المدير." }, { status: 403 });
  }

  const status = source.status === undefined ? undefined
    : STATUSES.includes(source.status as StaffTaskStatus) ? source.status as StaffTaskStatus : null;
  if (status === null) return NextResponse.json({ message: "حالة المهمة غير صالحة." }, { status: 400 });
  const priority = source.priority === undefined ? undefined
    : PRIORITIES.includes(source.priority as StaffTaskPriority) ? source.priority as StaffTaskPriority : null;
  if (priority === null) return NextResponse.json({ message: "أولوية المهمة غير صالحة." }, { status: 400 });

  const assignedTo = source.assignedTo === undefined ? undefined
    : source.assignedTo === null || source.assignedTo === "" ? null : Number(source.assignedTo);
  if (assignedTo !== undefined && assignedTo !== null && (!Number.isInteger(assignedTo) || assignedTo <= 0)) {
    return NextResponse.json({ message: "الموظف المكلّف غير صالح." }, { status: 400 });
  }
  if (assignedTo !== undefined && assignedTo !== null) {
    const staff = await activeStaffDirectory();
    if (!staff.some((one) => one.id === assignedTo)) {
      return NextResponse.json({ message: "الموظف غير موجود أو غير نشط." }, { status: 400 });
    }
  }
  const dueDate = source.dueDate === undefined ? undefined
    : source.dueDate === null || source.dueDate === "" ? null : String(source.dueDate);
  if (dueDate && !DATE_PATTERN.test(dueDate)) return NextResponse.json({ message: "تاريخ الاستحقاق غير صالح." }, { status: 400 });
  const details = source.details === undefined ? undefined
    : source.details === null ? null : String(source.details).trim().slice(0, 1500) || null;

  try {
    const updated = await updateStaffTask({ id: taskId, status: status ?? undefined, priority: priority ?? undefined, assignedTo, dueDate, details });
    if (!updated) return NextResponse.json({ message: "المهمة غير موجودة." }, { status: 404 });
    await recordAudit({
      action: "task.update", entity: "staff_tasks", entityId: taskId,
      entityLabel: updated.title, details: { الحالة: updated.status, الأولوية: updated.priority, المكلف: updated.assignedName },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(updated);
  } catch {
    return NextResponse.json({ message: "تعذّر تحديث المهمة." }, { status: 500 });
  }
}
