import { NextResponse } from "next/server";
import {
  activeStaffDirectory,
  createStaffTask,
  listStaffTasks,
  recordAudit,
  type StaffTaskPriority,
  type StaffTaskStatus,
} from "@/lib/db";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

const STATUSES: StaffTaskStatus[] = ["todo","in_progress","done","cancelled"];
const PRIORITIES: StaffTaskPriority[] = ["low","normal","high","urgent"];
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: Request) {
  if (!(await requireSession())) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  const raw = new URL(request.url).searchParams.get("status");
  const status = raw && STATUSES.includes(raw as StaffTaskStatus) ? raw as StaffTaskStatus : undefined;
  try {
    return NextResponse.json(await listStaffTasks(status));
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل المهام." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await requireSession();
  if (!session) {
    return NextResponse.json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, { status: 401 });
  }
  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ message: "طلب غير صالح." }, { status: 400 });
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const title = typeof source.title === "string" ? source.title.trim() : "";
  if (title.length < 2 || title.length > 160) {
    return NextResponse.json({ message: "اكتب عنوانًا واضحًا للمهمة." }, { status: 400 });
  }
  const priority = PRIORITIES.includes(source.priority as StaffTaskPriority)
    ? source.priority as StaffTaskPriority : "normal";
  const assignedTo = source.assignedTo === null || source.assignedTo === "" || source.assignedTo === undefined
    ? null : Number(source.assignedTo);
  if (assignedTo !== null && (!Number.isInteger(assignedTo) || assignedTo <= 0)) {
    return NextResponse.json({ message: "الموظف المكلّف غير صالح." }, { status: 400 });
  }
  if (assignedTo !== null) {
    const staff = await activeStaffDirectory();
    if (!staff.some((one) => one.id === assignedTo)) {
      return NextResponse.json({ message: "الموظف غير موجود أو غير نشط." }, { status: 400 });
    }
  }
  const patientId = source.patientId === null || source.patientId === "" || source.patientId === undefined
    ? null : Number(source.patientId);
  if (patientId !== null && (!Number.isInteger(patientId) || patientId <= 0)) {
    return NextResponse.json({ message: "رقم المريض غير صالح." }, { status: 400 });
  }
  const dueDate = typeof source.dueDate === "string" && source.dueDate
    ? source.dueDate : null;
  if (dueDate && !DATE_PATTERN.test(dueDate)) {
    return NextResponse.json({ message: "تاريخ الاستحقاق غير صالح." }, { status: 400 });
  }
  const details = typeof source.details === "string" && source.details.trim()
    ? source.details.trim().slice(0, 1500) : null;
  try {
    const task = await createStaffTask({
      title, details, priority, assignedTo, patientId, dueDate, createdBy: session.userId,
    });
    await recordAudit({
      action: "task.create", entity: "staff_tasks", entityId: task.id,
      entityLabel: task.title, details: { الأولوية: task.priority, المكلف: task.assignedName },
      actor: session.username, actorRole: session.role,
    });
    return NextResponse.json(task, { status: 201 });
  } catch {
    return NextResponse.json({ message: "تعذّر إنشاء المهمة." }, { status: 500 });
  }
}
