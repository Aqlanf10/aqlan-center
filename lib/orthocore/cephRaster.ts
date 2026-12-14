import type { CephRaster, CephRuler, MediaRecord, RecordStage } from "./types";

export function originalCephRaster(caseId: number, doc: {
  id: number; kind: string; orthoCaseId: number | null; mimeType: string;
  width: number | null; height: number | null;
}, stage: RecordStage): CephRaster | undefined {
  const { id, width, height } = doc;
  if (doc.kind !== "ceph" || doc.orthoCaseId !== caseId || !Number.isSafeInteger(id) || id <= 0
    || !/^image\/(png|jpeg|webp)$/.test(doc.mimeType)
    || !width || width < 1 || !Number.isSafeInteger(width)
    || !height || height < 1 || !Number.isSafeInteger(height)) return;
  return { version: "original-pixels-v1", caseId, mediaId: "doc-" + id, stage, width, height };
}

export function sameRaster(a?: CephRaster, b?: CephRaster): boolean {
  return !!a && !!b && a.version === "original-pixels-v1" && a.version === b.version
    && a.mediaId === b.mediaId && a.caseId === b.caseId && a.stage === b.stage
    && a.width === b.width && a.height === b.height;
}

// The incoming workspace may carry an echo, never the authority for image dimensions.
export function rasterForMedia(media?: MediaRecord, source = media?.cephRaster) {
  if (!media || !source || source.version !== "original-pixels-v1"
    || source.mediaId !== media.id || source.stage !== media.stage || !/^doc-[1-9]\d*$/.test(media.id)
    || media.originalUrl !== "/api/documents/" + media.id.slice(4)
    || (media.caseId != null && media.caseId !== "ortho-case-" + source.caseId)
    || media.isDerivedCopy || media.editorState?.rotationDeg !== 0 || media.editorState?.tiltDeg !== 0) return;
  return source;
}

export function unitPoint(p: {x: number; y: number}) {
  return !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
}

// No scale is inferred from legacy calibration or from a browser's CSS dimensions.
export function rulerScale(raster?: CephRaster, ruler?: CephRuler): number | null {
  if (!raster || !ruler || !sameRaster(raster, ruler.raster) || !unitPoint(ruler.p1) || !unitPoint(ruler.p2)
    || !Number.isFinite(ruler.knownMm) || ruler.knownMm <= 0) return null;
  const { p1, p2, knownMm } = ruler;
  const pixels = Math.hypot((p2.x - p1.x) * raster.width, (p2.y - p1.y) * raster.height);
  const scale = Number((pixels / knownMm).toFixed(3));
  return Number.isFinite(scale) && scale > 0 ? scale : null;
}
