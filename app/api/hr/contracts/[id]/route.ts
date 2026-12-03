import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import {
  getContractById,
  HrContractMutationError,
  updateContract,
  transitionContractStatus,
  createContractAddendum,
  listContractAddenda,
  type UpdateContractInput,
  type CreateAddendumInput,
} from "@/lib/hr-contracts-attendance";
import type { HrContractStatus } from "@/lib/hr-contracts-attendance-shared";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const FORBIDDEN_MSG = "إدارة العقود للمدير وحده.";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
  });
  if (!guard.ok) return guard.response;

  const { id } = await params;
  try {
    const contract = await getContractById(id);
    if (!contract) {
      return jsonNoStore({ message: "العقد غير موجود." }, 404);
    }
    const addenda = await listContractAddenda(id);
    return jsonNoStore({ contract, addenda });
  } catch (error) {
    console.error("Failed to get contract:", error);
    return jsonNoStore({ message: "تعذّر جلب العقد." }, 500);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const { id } = await params;
  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }

  const payload = (body ?? {}) as Record<string, any>;

  try {
    if (payload.action === "transition") {
      const { status, reason } = payload as { status: HrContractStatus; reason?: string };
      if (!status) {
        return jsonNoStore({ message: "يرجى تحديد الحالة الجديدة." }, 400);
      }
      const updated = await transitionContractStatus(id, status, reason || "تحديث حالة العقد", session);
      return jsonNoStore(updated);
    } else {
      const updated = await updateContract(id, payload as UpdateContractInput, session);
      return jsonNoStore(updated);
    }
  } catch (error: any) {
    console.error("Failed to update contract:", error);
    return jsonNoStore(
      { message: error?.message || "تعذّر تحديث العقد." },
      error instanceof HrContractMutationError ? error.status : 400
    );
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  const { id } = await params;
  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }

  const payload = (body ?? {}) as Record<string, any>;
  if (!payload.title || !payload.startDate || (!payload.addendumReason && !payload.reason)) {
    return jsonNoStore(
      { message: "يرجى تعبئة عنوان الملحق وتاريخ السريان وسبب التعديل." },
      400
    );
  }

  try {
    const input: CreateAddendumInput = {
      title: String(payload.title),
      startDate: String(payload.startDate || payload.effectiveDate),
      endDate: payload.endDate || null,
      addendumReason: String(payload.addendumReason || payload.reason || "تعديل بنود العقد"),
      termsPayload: payload.termsPayload || {},
      baseSalaryMinor: payload.baseSalaryMinor !== undefined ? Number(payload.baseSalaryMinor) : undefined,
      salaryCurrency: payload.salaryCurrency || undefined,
      salaryPeriod: payload.salaryPeriod || undefined,
      commissionRatePercent: payload.commissionRatePercent !== undefined ? Number(payload.commissionRatePercent) : undefined,
      notes: payload.notes || null,
    };
    const addendum = await createContractAddendum(id, input, session);
    return jsonNoStore(addendum, 201);
  } catch (error: any) {
    console.error("Failed to create contract addendum:", error);
    return jsonNoStore(
      { message: error?.message || "تعذّر إضافة الملحق." },
      error instanceof HrContractMutationError ? error.status : 400
    );
  }
}
