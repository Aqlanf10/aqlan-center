import { NextResponse } from "next/server";
import { CLINIC_TIME_ZONE, getSettings, listPendingProposals, recordProposalContact } from "@/lib/db";
import { followUpDaysFrom, proposalTiming, sortProposals } from "@/lib/consultation-followup";
import { bodyErrorResponse, readJsonBody } from "@/lib/http-body";
import { clinicDateString } from "@/lib/schedule";
import { JSON_BODY_LIMIT_BYTES } from "@/lib/security-limits";
import { NO_STORE_HEADERS, hasAnyLiveCap, requireLiveGovernanceAccess } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

const jsonNoStore = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/** (P1-E) عروض العلاج المعلّقة للمتابعة — للإدارة والاستقبال. */
export async function GET() {
  const gate = await requireLiveGovernanceAccess({ legacyRoleBoundary: ["admin", "reception"],
    anyOf: ["clinical.plans.edit", "finance.invoices.create", "appointments.create"],
    forbiddenMessage: "متابعة عروض العلاج للإدارة والاستقبال.",
  });
  if (!gate.ok) return gate.response;
  const { actor } = gate;
  try {
    const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
    const followUpDays = followUpDaysFrom((await getSettings())["followup.proposal_days"]);
    const rows = await listPendingProposals({
      includeMoney: hasAnyLiveCap(actor, [
        "finance.patient_balance.view",
        "finance.invoices.view",
        "finance.payments.collect",
      ]),
    });
    const proposals = sortProposals(rows.map((row) => ({
      ...row,
      timing: proposalTiming({ createdOn: row.createdOn, lastContactOn: row.lastContactOn, today, followUpDays }),
    })));
    return jsonNoStore({ proposals, followUpDays, today });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل عروض العلاج المعلّقة." }, { status: 500 });
  }
}

/** (P1-E) تسجيل تواصلٍ مع المريض بشأن عرضه — بملاحظة اختيارية تُدقَّق. */
export async function POST(request: Request) {
  const gate = await requireLiveGovernanceAccess({ legacyRoleBoundary: ["admin", "reception"],
    anyOf: ["clinical.plans.edit", "finance.invoices.create", "appointments.create"],
    forbiddenMessage: "متابعة عروض العلاج للإدارة والاستقبال.",
  });
  if (!gate.ok) return gate.response;
  const { session } = gate;
  let body: unknown;
  try { body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES); } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return jsonNoStore({ message: "طلب غير صالح." }, 400);
  }
  const source = (body ?? {}) as Record<string, unknown>;
  const planId = Number(source.planId);
  if (!Number.isInteger(planId) || planId <= 0) {
    return jsonNoStore({ message: "رقم الخطة غير صالح." }, 400);
  }
  const note = typeof source.note === "string" && source.note.trim() ? source.note.trim().slice(0, 300) : null;
  try {
    const saved = await recordProposalContact({ planId, note, actor: session.username, actorRole: session.role });
    if (!saved.ok) return jsonNoStore({ message: saved.message }, saved.status);
    return jsonNoStore(saved);
  } catch {
    return NextResponse.json({ message: "تعذّر تسجيل التواصل." }, { status: 500 });
  }
}
