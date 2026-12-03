import { NextResponse } from "next/server";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { NO_STORE_HEADERS, requireLiveGovernanceAccess } from "@/lib/staff-governance";
import {
  createContract,
  HrContractMutationError,
  listContracts,
  type CreateContractInput,
} from "@/lib/hr-contracts-attendance";
import type {
  HrContractStatus,
  HrContractTemplateKind,
} from "@/lib/hr-contracts-attendance-shared";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

const FORBIDDEN_MSG = "إدارة العقود للمدير وحده.";

export async function GET(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
  });
  if (!guard.ok) return guard.response;

  const url = new URL(request.url);
  const staffIdStr = url.searchParams.get("staffId");
  const staffId = staffIdStr ? parseInt(staffIdStr, 10) : undefined;
  const status = (url.searchParams.get("status") as HrContractStatus) || undefined;
  const rawKind = url.searchParams.get("contractKind") || url.searchParams.get("templateKind");
  const templateKind = (rawKind as HrContractTemplateKind | null) || undefined;

  try {
    const contracts = await listContracts({ staffId, status, templateKind });
    return jsonNoStore(contracts);
  } catch (error) {
    console.error("Failed to list contracts:", error);
    return jsonNoStore({ message: "تعذّر تحميل العقود." }, 500);
  }
}

export async function POST(request: Request) {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["hr.staff.manage", "hr.payroll.manage"],
    forbiddenMessage: FORBIDDEN_MSG,
  });
  if (!guard.ok) return guard.response;
  const { session } = guard;

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }

  const payload = (body ?? {}) as Record<string, unknown>;
  if (!payload.staffId || !payload.title || !payload.startDate) {
    return jsonNoStore(
      { message: "يرجى تعبئة الحقول الإلزامية: الموظف، المسمى، وتاريخ البدء." },
      400
    );
  }

  try {
    const input: CreateContractInput = {
      staffId: Number(payload.staffId),
      templateKind: ((payload.templateKind || payload.contractKind || "support_staff") as HrContractTemplateKind),
      title: String(payload.title),
      startDate: String(payload.startDate),
      endDate: payload.endDate ? String(payload.endDate) : null,
      probationEndDate: payload.probationEndDate ? String(payload.probationEndDate) : null,
      noticePeriodDays: payload.noticePeriodDays ? Number(payload.noticePeriodDays) : 30,
      termsPayload:
        payload.termsPayload && typeof payload.termsPayload === "object"
          ? (payload.termsPayload as Record<string, unknown>)
          : {},
      compensationKind: ((payload.compensationKind || "salary") as CreateContractInput["compensationKind"]),
      baseSalaryMinor: payload.baseSalaryMinor != null && payload.baseSalaryMinor !== "" ? Number(payload.baseSalaryMinor) : null,
      salaryCurrency: payload.salaryCurrency
        ? String(payload.salaryCurrency)
        : payload.currency
        ? String(payload.currency)
        : null,
      salaryPeriod: payload.salaryPeriod ? String(payload.salaryPeriod) : null,
      commissionRatePercent: payload.commissionRatePercent != null && payload.commissionRatePercent !== "" ? Number(payload.commissionRatePercent) : null,
      doctorPartyId: payload.doctorPartyId ? Number(payload.doctorPartyId) : null,
      notes: payload.notes ? String(payload.notes) : null,
    };
    const contract = await createContract(input, session);
    return jsonNoStore(contract, 201);
  } catch (error: unknown) {
    console.error("Failed to create contract:", error);
    const message = error instanceof Error && error.message ? error.message : "تعذّر إنشاء العقد.";
    return jsonNoStore(
      { message },
      error instanceof HrContractMutationError ? error.status : 400
    );
  }
}
