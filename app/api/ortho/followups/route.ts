import { NextResponse } from "next/server";
import {
  CLINIC_TIME_ZONE, doctorOwnedPatientIds, orthoFollowupBoard,
} from "@/lib/db";
import { classifyFollowups, groupByBucket, BUCKET_ORDER } from "@/lib/ortho-followup";
import { clinicDateString } from "@/lib/schedule";
import { resolveSessionOrthoPermissions } from "@/lib/ortho-privacy-db";
import { requireLiveGovernanceAccess, NO_STORE_HEADERS } from "@/lib/staff-governance";

export const dynamic = "force-dynamic";

export async function GET() {
  const guard = await requireLiveGovernanceAccess({
    anyOf: ["clinical.ortho.view", "appointments.view"],
    forbiddenMessage: "غير مصرّح بالوصول للوحة متابعة التقويم.",
  });
  if (!guard.ok) return guard.response;
  const { session, actor } = guard;

  if (session.role !== "reception") {
    const orthoPerms = await resolveSessionOrthoPermissions(session, { tab: "dashboard" });
    if (
      !orthoPerms.isOwner &&
      (!orthoPerms.permissions["ortho.module.access"] || !orthoPerms.permissions["ortho.tab.dashboard"])
    ) {
      return NextResponse.json({ message: "غير مصرّح بالوصول للوحة متابعة التقويم." }, { status: 403, headers: NO_STORE_HEADERS });
    }
  }
  const today = clinicDateString(new Date(), CLINIC_TIME_ZONE);
  try {
    let board = await orthoFollowupBoard(today);

    if (!actor.isOwner && actor.patientScope === "none") {
      board = [];
    } else if (!actor.isOwner && actor.patientScope === "own") {
      const doctorPartyId = actor.clinicianPartyId ?? (typeof session.partyId === "number" ? session.partyId : null);
      if (!doctorPartyId) {
        board = [];
      } else {
        const candidateIds = Array.from(new Set(board.map((row) => row.patientId)));
        const owned = await doctorOwnedPatientIds(doctorPartyId, candidateIds)
          .catch(() => new Set<number>());
        board = board.filter((row) => owned.has(row.patientId));
      }
    }

    const classified = classifyFollowups({ cases: board, today });
    const hideClinicalWires = !actor.isOwner && !actor.effective["clinical.ortho.view"];
    const rows = hideClinicalWires
      ? classified.map((r) => ({ ...r, phase: "" as typeof r.phase, upperWire: null, lowerWire: null }))
      : classified;
    const groups = groupByBucket(rows);
    const buckets = BUCKET_ORDER.map((bucket) => ({
      bucket,
      count: groups.get(bucket)?.length ?? 0,
      rows: groups.get(bucket) ?? [],
    }));
    return NextResponse.json({ today, buckets }, { headers: NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ message: "تعذّر تحميل لوحة متابعة التقويم." }, { status: 500, headers: NO_STORE_HEADERS });
  }
}
