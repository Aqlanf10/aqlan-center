import { originalCephRaster, rasterForMedia, rulerScale, sameRaster } from "@/lib/orthocore/cephRaster";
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

describe("server-derived original ceph raster", () => {
  const doc = {id: 12, kind: "ceph", mimeType: "image/png", width: 600, height: 300, orthoCaseId: 1};
  const raster = originalCephRaster(1, doc, "T0")!;
  const ruler = { raster, knownMm: 30, p1: {x:.2, y:.3}, p2: {x:.4, y:.3} };
  const media = { ...image("doc-12"), originalUrl: "/api/documents/12", cephRaster: raster,
    editorState: {rotationDeg: 0, tiltDeg: 0} as MediaRecord["editorState"] };
  it("requires the exact document, supported original and stage, without unverified rotations", () => {
    expect(rasterForMedia(media)).toEqual(raster);
    for (const attributes of [{width:0}, {height:null}, {height:.5}, {orthoCaseId:2}, {orthoCaseId:null},
      {kind:"photo"}, {mimeType:"application/pdf"}]) {
      expect(originalCephRaster(1,{...doc,...attributes},"T0")).toBeUndefined();
    }
    for (const attributes of [{id:"doc-13"}, {caseId:"ortho-case-2"}, {stage:"T1" as const}, {originalUrl:"/api/documents/13"},
      {isDerivedCopy:true}, {editorState:{...media.editorState, rotationDeg:90}}, {editorState:{...media.editorState, tiltDeg:5}}]) {
      expect(rasterForMedia({...media,...attributes})).toBeUndefined();
    }
  });
  it("never reuses old calibration; derives distinct horizontal and vertical scales from original pixels", () => {
    expect(sameRaster(undefined,undefined)).toBe(false);
    expect(rulerScale(undefined, ruler)).toBeNull();
    expect(rulerScale(raster,undefined)).toBeNull();
    expect(rulerScale(raster,ruler)).toBe(4);
    expect(rulerScale(raster,{...ruler,p2:{x:.2,y:.5}})).toBe(2);
    expect(rulerScale(raster,{...ruler,knownMm:0})).toBeNull();
    expect(rulerScale(raster,{...ruler,p2:ruler.p1})).toBeNull();
    for (const delta of [{width:601},{height:600},{stage:"T1" as const},{caseId:2},{mediaId:"doc-13"}]) {
      expect(rulerScale({...raster, ...delta},ruler)).toBeNull();
    }
  });
});
