import "server-only";
import { NextResponse } from "next/server";
import { runCanonicalReadSnapshot } from "./canonical-read-snapshot";
import { patientInDoctorScopeWith } from "./db";
import { isAllowedFileMime, isAllowedVoiceMime, isBase64, MAX_FILE_BYTES, MAX_VOICE_BYTES, normalizeVoiceMime, sanitizeFileName } from "./messages";
import { staffAdmissionRefusal } from "./staff-capability-editor";
import type { VerifiedDurableSession } from "./staff-durable-session";

type AttachmentKind = "file" | "voice";
interface Metadata {
  sender_type: string; sender_user_id: number | null; sender_patient_id: number | null;
  recipient_type: string; recipient_user_id: number | null; recipient_patient_id: number | null;
}

export async function readCanonicalMessageAttachment(session: VerifiedDurableSession, id: number, kind: AttachmentKind) {
  const max = kind === "file" ? MAX_FILE_BYTES : MAX_VOICE_BYTES;
  // The two fixed identifiers never come from a request string.
  const dataColumn = kind === "file" ? "file_data" : "voice_data";
  return runCanonicalReadSnapshot(session, "messages.use", async (q, scope) => {
    // Authorize against metadata in the same REPEATABLE READ snapshot *before*
    // selecting potentially large/private message contents.
    const { rows: [meta] } = await q.query<Metadata>(
      `SELECT sender_type,sender_user_id,sender_patient_id,recipient_type,recipient_user_id,recipient_patient_id
       FROM messages WHERE id=$1 AND kind=$2 AND deleted_at IS NULL`, [id, kind]);
    if (!meta) return null;
    if (meta.sender_type === "user" && meta.recipient_type === "user") {
      if (meta.sender_user_id !== scope.userId && meta.recipient_user_id !== scope.userId) return null;
    } else if (!(meta.sender_type === "user" && meta.recipient_type === "staff_all")) {
      const patient = meta.sender_patient_id ?? meta.recipient_patient_id;
      if (!patient || scope.patientScope.kind === "none") return null;
      if (!(meta.sender_type === "patient" && meta.recipient_type === "staff_all")
        && !(meta.sender_type === "user" && meta.recipient_type === "patient")) return null;
      if (scope.patientScope.kind === "own" && !(await patientInDoctorScopeWith(q, scope.patientScope.clinicianPartyId, patient))) return null;
    }
    const { rows: [payload] } = await q.query<{ mime: string | null; data: string | null; name: string | null }>(
      `SELECT ${kind === "file" ? "file_mime" : "voice_mime"} AS mime,${dataColumn} AS data,
         ${kind === "file" ? "file_name" : "NULL::text"} AS name FROM messages
       WHERE id=$1 AND deleted_at IS NULL AND char_length(${dataColumn}) <= $2`, [id, Math.ceil(max / 3) * 4]);
    if (!payload?.mime || !payload.data || !isBase64(payload.data)) return null;
    if (kind === "file" ? !isAllowedFileMime(payload.mime) : !isAllowedVoiceMime(payload.mime)) return null;
    return { mime: kind === "file" ? payload.mime.trim().toLowerCase() : normalizeVoiceMime(payload.mime), data: payload.data,
      name: payload.name ? sanitizeFileName(payload.name) : null };
  }, { errorPrefix: "CANONICAL_MESSAGE_ATTACHMENT", maxBytes: Math.ceil(max / 3) * 4 + 4096 });
}

export async function canonicalMessageAttachmentResponse(session: VerifiedDurableSession, id: number, kind: AttachmentKind) {
  const noStore = { "Cache-Control": "private, no-store" };
  try {
    const payload = await readCanonicalMessageAttachment(session, id, kind);
    if (!payload) return NextResponse.json({ message: "المرفق غير موجود." }, { status: 404, headers: noStore });
    const buffer = Buffer.from(payload.data, "base64");
    if (buffer.length > (kind === "file" ? MAX_FILE_BYTES : MAX_VOICE_BYTES)) return NextResponse.json({ message: "المرفق غير موجود." }, { status: 404, headers: noStore });
    const headers: Record<string, string> = { ...noStore, "Content-Type": payload.mime, "Content-Length": String(buffer.length), "X-Content-Type-Options": "nosniff", "Accept-Ranges": "none" };
    if (kind === "file") headers["Content-Disposition"] = `${payload.mime.startsWith("image/") ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(payload.name || "attachment")}`;
    return new NextResponse(new Uint8Array(buffer), { status: 200, headers });
  } catch (error) {
    const refusal = staffAdmissionRefusal(error);
    return NextResponse.json({ message: "المرفق غير متاح ضمن صلاحياتك." }, { status: refusal?.status ?? 500, headers: noStore });
  }
}
