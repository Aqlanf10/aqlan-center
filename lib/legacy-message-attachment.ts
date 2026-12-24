import "server-only";
import { ensureSchema, getPool } from "./db";
import { isBase64, isAllowedFileMime, isAllowedVoiceMime, normalizeVoiceMime, sanitizeFileName, MAX_FILE_BYTES, MAX_VOICE_BYTES } from "./messages";

type AttachmentKind = "file" | "voice";

/** Portal/legacy attachment admission reads ownership metadata only. */
export async function messageAttachmentMetadata(id: number, kind: AttachmentKind) {
  await ensureSchema();
  const { rows: [row] } = await getPool().query<{
    sender_type: "user" | "patient"; sender_user_id: number | null; sender_patient_id: number | null;
    recipient_type: "user" | "patient" | "staff_all"; recipient_user_id: number | null; recipient_patient_id: number | null;
  }>(`SELECT sender_type,sender_user_id,sender_patient_id,recipient_type,recipient_user_id,recipient_patient_id
      FROM messages WHERE id=$1 AND kind=$2 AND deleted_at IS NULL
      AND (($2='file' AND file_data IS NOT NULL) OR ($2='voice' AND voice_data IS NOT NULL))`, [id, kind]);
  if (!row) return null;
  return { senderType: row.sender_type, senderUserId: row.sender_user_id, senderPatientId: row.sender_patient_id,
    recipientType: row.recipient_type, recipientUserId: row.recipient_user_id, recipientPatientId: row.recipient_patient_id };
}

/** Call only after the route proves the owner of the preceding immutable ownership
 * metadata. A concurrent delete still defeats this body read. */
async function readAdmittedBody(id: number, kind: AttachmentKind) {
  const max = kind === "file" ? MAX_FILE_BYTES : MAX_VOICE_BYTES;
  const column = kind === "file" ? "file_data" : "voice_data";
  const { rows: [row] } = await getPool().query<{ mime: string | null; name: string | null; data: string | null }>(
    `SELECT ${kind === "file" ? "file_mime" : "voice_mime"} AS mime, ${kind === "file" ? "file_name" : "NULL::text"} AS name,
     ${column} AS data FROM messages WHERE id=$1 AND kind=$2 AND deleted_at IS NULL AND char_length(${column}) <= $3`,
    [id, kind, Math.ceil(max / 3) * 4]);
  if (!row?.mime || !row.data || !isBase64(row.data) || Buffer.from(row.data, "base64").length > max) return null;
  if (kind === "file" ? !isAllowedFileMime(row.mime) : !isAllowedVoiceMime(row.mime)) return null;
  return { mime:kind === "file" ? row.mime.trim().toLowerCase() : normalizeVoiceMime(row.mime),
    name:row.name ? sanitizeFileName(row.name) : null,data:row.data };
}

export const admittedFileMessagePayload = (id: number) => readAdmittedBody(id, "file");
export const admittedVoiceMessagePayload = (id: number) => readAdmittedBody(id, "voice");
