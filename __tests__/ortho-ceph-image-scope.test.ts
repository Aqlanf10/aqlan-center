import { describe, expect, it } from "vitest";
import { cephScope, hasTraceImageId, selectCephImage } from "@/lib/orthocore/cephImageScope";
import type { MeasurementAnalysis, MediaRecord, RecordStage } from "@/lib/orthocore/types";

const image = (id: string, stage: RecordStage = "T0", caseId?: string): MediaRecord => ({
  id, stage, caseId, originalUrl: "/synthetic/" + id, viewType: "lateral_ceph", mediaKind: "radiograph",
} as MediaRecord);
const trace = (id: string, linkedMediaId?: string, stage: RecordStage = "T0"): MeasurementAnalysis => ({
  id, linkedMediaId, stage, analysisType: "cephalometric", landmarks: { S: { x: 0.3, y: 0.6 } },
  version: 1, templateName: "synthetic", normSource: "fixture", calibrationValid: false,
  calibrationSource: "none", metrics: [], examiner: "SYN", createdAt: "2026-01-01T00:00:00Z",
});
const scope = (media: MediaRecord[], analyses: MeasurementAnalysis[]) => cephScope({ id: "ortho-case-1", media, analyses });

describe("exact ceph tracing image", () => {
  it("keeps the latest linked trace and its earlier snapshots separate from a same-stage peer", () => {
    const a = trace("new-a", "A"), b = trace("new-b", "B"), old = trace("old-a", "A");
    const view = scope([image("A"), image("B")], [b, a, old]);
    expect(selectCephImage(view, "T0", "A")).toMatchObject({current: a, baseline: a});
    expect(selectCephImage(view, "T0", "B")).toMatchObject({current: b, baseline: b});
    expect(view.history).toEqual([b, a, old]);
    expect(selectCephImage(view, "T0", "a").image).toBeUndefined();
    expect(selectCephImage(view, "T1", "A").current).toBeUndefined();
  });

  it.each([null, undefined, "", " ", " A", "A ", 0, "0", "doc-0", "doc-000"])("never treats %j as a link", id => {
    expect(hasTraceImageId(id)).toBe(false);
    const historical = trace("unlinked", id as string);
    const view = scope([image("A")], [historical]);
    expect(view.history).toEqual([historical]);
    expect(view.linked).toEqual([]);
    expect(selectCephImage(view, "T0").current).toBeUndefined();
  });

  it("refuses duplicate media, wrong case, absent selection, missing or wrong-stage links and duplicate analysis IDs", () => {
    const view = scope([image("A"), image("A", "T2"), image("B", "T0", "ortho-case-2"), image("C", "T0", "ortho-case-1")],
      [trace("1","A"), trace("2","B"), trace("3","C","T2"), trace("4","C"), trace("4","C"), trace("5","gone")]);
    expect(view.images.map(m => m.id)).toEqual(["C"]);
    expect(view.linked).toEqual([]);
    expect(view.history).toHaveLength(6);
    expect(selectCephImage(view, "T0", "gone").image).toBeUndefined();
    expect(selectCephImage(view, "T0", "B").image).toBeUndefined();
  });

  it("excludes examples and manual input; never guesses between baseline sources", () => {
    const a = trace("a","A"), b = trace("b","B");
    const view = scope([image("A"), image("B"), image("C", "T1")], [
      { ...trace("manual","C","T1"), isManualEntry: true }, { ...trace("example","C","T1"), isExamplePreview: true },
      { ...trace("manual2","C","T1"), analysisSystem:"manual" }, a, b,
    ]);
    expect(view.linked).toEqual([a,b]);
    const active = selectCephImage(view, "T1");
    expect(active.image?.id).toBe("C");
    expect(active.current).toBeUndefined();
    expect(active.baseline).toBeUndefined();
    expect(selectCephImage(scope(view.images, [a]), "T1").baseline).toBe(a);
  });
});
