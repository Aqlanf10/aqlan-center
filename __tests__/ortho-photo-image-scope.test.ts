import { describe, expect, it } from "vitest";
import { photoScope, selectPhoto } from "@/lib/orthocore/photoImageScope";
import type { MeasurementAnalysis, MediaRecord, RecordStage } from "@/lib/orthocore/types";

const image = (id: string, stage: RecordStage = "T0", extra?: Partial<MediaRecord>): MediaRecord => ({
  id, stage, originalUrl: "/synthetic/" + id, viewType: "extraoral_smile", mediaKind: "photo", ...extra,
} as MediaRecord);
const snapshot = (id: string, linkedMediaId?: string, stage: RecordStage = "T0"): MeasurementAnalysis => ({
  id, linkedMediaId, stage, analysisType: "photo_analysis", photoViewMode: "smile", landmarks: { ChR: { x: .3, y: .6 } },
  version: 1, templateName: "SYN", normSource: "fixture", calibrationValid: false,
  calibrationSource: "none", metrics: [], examiner: "SYN", createdAt: "2026-01-01T00:00:00Z",
});
const scope = (media: MediaRecord[], analyses: MeasurementAnalysis[]) => photoScope({ id: "ortho-case-1", media, analyses });

describe("photo analysis identity", () => {
  it("hydrates only the selected stage, photograph and view, preserving the latest-first history", () => {
    const a = snapshot("new-a", "A"), b = snapshot("new-b", "B"), other = snapshot("past", "C", "T1");
    const frontal = { ...a, id: "front", photoViewMode: "frontal" as const };
    const s = scope([image("A"), image("B"), image("C", "T1")], [other, b, frontal, a, snapshot("old-a", "A")]);
    expect(selectPhoto(s, "T0", "smile").image).toBeUndefined();
    expect(selectPhoto(s, "T0", "smile", "A").current).toBe(a);
    expect(selectPhoto(s, "T0", "smile", "B").current).toBe(b);
    expect(selectPhoto(s, "T0", "frontal", "A").current).toBe(frontal);
    expect(selectPhoto(s, "T0", "profile", "A").current).toBeUndefined();
    expect(selectPhoto(s, "T1", "smile").current).toBe(other);
    expect(selectPhoto(s, "T1", "smile", "A").image).toBeUndefined();
    expect(selectPhoto(s, "T1", "smile", "missing").image).toBeUndefined();
    expect(selectPhoto(s, "T1", "smile", "").image).toBeUndefined();
  });

  it("keeps rotating URL inputs separate from stable media/document IDs", () => {
    const row = snapshot("old", "med-1");
    for (const token of ["one", "two"]) {
      const s = scope([image("med-1", "T0", { originalUrl: "/api/documents/42?v=" + token })], [row]);
      expect(selectPhoto(s, "T0", "smile").current).toBe(row);
    }
    const images = [image("med-1", "T0", { originalUrl: "/api/documents/42" }), image("doc-42")];
    expect(scope(images, [row]).images).toHaveLength(0);
  });

  it("rejects mismatching document metadata, duplicate media IDs and a foreign case", () => {
    for (const media of [[image("A"), image("A", "T1")], [image("A", "T0", { caseId: "ortho-case-2" })],
      [image("doc-9", "T0", { originalUrl: "/api/documents/4" })], [image("doc-9", "T0", {documentId: 5})]]) {
      expect(scope(media, []).images).toHaveLength(0);
    }
  });

  it("leaves unlinked, ambiguous, wrong-stage, preview or unknown-view history out of drafts", () => {
    const rows = [snapshot("x", "A"), snapshot("x", "B"), snapshot("w", "A", "T1"),
      { ...snapshot("m", "A"), photoViewMode: undefined }, { ...snapshot("p", "A"), isExamplePreview: true },
      ...[undefined, "", "0", "doc-0", " A ", "a"].map((id,i) => snapshot("u" + i, id))];
    const s = scope([image("A"), image("B")], rows);
    expect(s.linked).toEqual([]);
    expect(rows.every(r => !s.isLinked(r))).toBe(true);
  });
});
