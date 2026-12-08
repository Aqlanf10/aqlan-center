import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { sessionCredentialVersion, type SessionPayload } from "./auth";
import { NO_STORE } from "./canonical-patient-http";
import { ensureSchema, getPool, insertAuditRow, type DbClient, type DbPool } from "./db";
import { bodyErrorResponse, readJsonBody } from "./http-body";
import { readStaffEntryMode, staffLifecycleLockKey } from "./legacy-staff-schema.mjs";
import {
  OWNER_HR_TRASH_RETENTION_DAYS,
  OWNER_HR_TRASH_SETTING_KEY,
} from "./owner-hr-trash-sql";
import { JSON_BODY_LIMIT_BYTES } from "./security-limits";
import { requireSession } from "./session";
import { loadLockedSessionAuthority } from "./staff-authority-proof-internal";
import { staffAdmissionRefusal } from "./staff-capability-editor";
import { revalidateVerifiedDurableSession, type VerifiedDurableSession } from "./staff-durable-session";
import { currentStaffEntryMode } from "./staff-entry-mode";
import { staffIdentitySchemaName } from "./staff-identity-substrate-schema.mjs";
import { selectRequestStaffEnvelope } from "./staff-session-admission";
import { withIsolation } from "./transactions";
import { readExplicitOwner } from "./verified-owner-binding";

export type OwnerHrTrashEntityKind = "hr_contract" | "hr_staff";

export class OwnerHrTrashError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "OwnerHrTrashError";
  }
}

export interface OwnerHrTrashImpactSnapshot {
  readonly staffId: number | null;
  readonly staffName: string | null;
  readonly contractNumber: string | null;
  readonly status: string;
  readonly linkedUserId: number | null;
  readonly linkedPartyId: number | null;
  readonly childDraftContractIds: readonly number[];
}

export interface StoredOwnerHrTrashItem {
  readonly trashId: string;
  readonly parentTrashId: string | null;
  readonly entityKind: OwnerHrTrashEntityKind;
  readonly entityId: number;
  readonly entityLabel: string;
  readonly preTrashStatus: string;
  readonly linkedUserId: number | null;
  readonly linkedPartyId: number | null;
  readonly trashedAt: string;
  readonly expiresAt: string;
  readonly trashedByUserId: number;
  readonly trashedByUsername: string;
  readonly reason: string;
  readonly impactSnapshot: OwnerHrTrashImpactSnapshot;
  restoredAt: string | null;
  restoredByUserId: number | null;
  restoredByUsername: string | null;
  restoreReason: string | null;
  expiredOverrideUsed: boolean;
}

interface StoredOwnerHrTrashLedger {
  version: 1;
  items: StoredOwnerHrTrashItem[];
}

export interface OwnerHrTrashItemView extends StoredOwnerHrTrashItem {
  readonly windowStatus: "active" | "expired" | "restored";
  readonly daysRemaining: number;
}

export interface OwnerHrTrashImpactPreview {
  readonly entityKind: OwnerHrTrashEntityKind;
  readonly entityId: number;
  readonly entityLabel: string;
  readonly eligible: boolean;
  readonly retentionDays: number;
  readonly autoPurge: false;
  readonly recommendedAlternative: "none" | "archive_or_terminate";
  readonly impactSnapshot: OwnerHrTrashImpactSnapshot;
  readonly blockers: ReadonlyArray<{ readonly code: string; readonly message: string }>;
}

export interface OwnerHrTrashBinView {
  readonly retentionDays: number;
  readonly autoPurge: false;
  readonly activeItems: readonly OwnerHrTrashItemView[];
  readonly restoredHistory: readonly OwnerHrTrashItemView[];
  readonly candidates: {
    readonly draftContracts: ReadonlyArray<{
      readonly id: number;
      readonly contractNumber: string;
      readonly title: string;
      readonly status: string;
      readonly staffId: number;
      readonly staffName: string;
    }>;
    readonly staffProfiles: ReadonlyArray<{
      readonly id: number;
      readonly fullName: string;
      readonly jobTitle: string;
      readonly department: string;
      readonly workStatus: string;
      readonly hasLinkedAccount: boolean;
    }>;
  };
}

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function posInt(raw: unknown): number | null {
  const n =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^[1-9]\d*$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= 2_147_483_647 ? n : null;
}

function parseEntityKind(raw: unknown): OwnerHrTrashEntityKind {
  if (raw === "hr_contract" || raw === "hr_staff") return raw;
  throw new OwnerHrTrashError(
    "invalid_entity_kind",
    400,
    "نوع السجل في سلة المحذوفات يجب أن يكون hr_contract أو hr_staff.",
  );
}

function toTrashItemView(item: StoredOwnerHrTrashItem, nowMs: number): OwnerHrTrashItemView {
  const expiresMs = Date.parse(item.expiresAt);
  const diffMs = Number.isFinite(expiresMs) ? expiresMs - nowMs : 0;
  const daysRemaining = Math.max(0, Math.ceil(diffMs / MS_PER_DAY));
  const windowStatus: OwnerHrTrashItemView["windowStatus"] =
    item.restoredAt !== null ? "restored" : diffMs >= 0 ? "active" : "expired";
  return {
    ...item,
    windowStatus,
    daysRemaining,
  };
}

async function verifyProtectedOwnerOn(
  client: DbClient,
  options: {
    readonly legacySession?: SessionPayload | null;
    readonly canonicalSession?: VerifiedDurableSession | null;
  },
  s: string,
): Promise<{ ownerUserId: number; ownerUsername: string; mode: "legacy" | "canonical" }> {
  const mode = (await readStaffEntryMode(client, s)) === "canonical" ? "canonical" : "legacy";
  if (mode === "canonical") {
    if (!options.canonicalSession) {
      throw new OwnerHrTrashError(
        "canonical_session_required",
        403,
        "سلة محذوفات المالك تتطلب جلسة الهوية الموحّدة المختومة للمالك المحمي.",
      );
    }
    const proof = await loadLockedSessionAuthority(client, options.canonicalSession, s);
    if (!proof.access.isOwner || proof.user.id !== proof.ownerUserId) {
      throw new OwnerHrTrashError(
        "forbidden_not_protected_owner",
        403,
        "سلة المحذوفات والاستعادة محصورة حصريًا بالمالك المحمي.",
      );
    }
    return {
      ownerUserId: proof.ownerUserId,
      ownerUsername: proof.user.username,
      mode: "canonical",
    };
  }

  const session = options.legacySession;
  if (
    !session
    || !Number.isSafeInteger(session.userId)
    || session.userId <= 0
    || typeof session.username !== "string"
    || !session.username.trim()
    || typeof session.credentialVersion !== "string"
    || !session.credentialVersion
    || typeof session.expiresAt !== "number"
    || session.expiresAt <= Date.now()
  ) {
    throw new OwnerHrTrashError("unauthenticated", 401, "انتهت الجلسة. سجّل الدخول من جديد.");
  }

  const { rows: [user] } = await client.query<{
    id: number;
    username: string;
    role: string;
    is_active: boolean;
    password_hash: string;
  }>(
    `SELECT id, username, role, is_active, password_hash
       FROM ${s}.users
      WHERE id = $1
      LIMIT 1
      FOR SHARE`,
    [session.userId],
  );
  if (
    !user
    || !user.is_active
    || user.username.toLowerCase() !== session.username.toLowerCase()
    || sessionCredentialVersion(user.password_hash) !== session.credentialVersion
  ) {
    throw new OwnerHrTrashError("unauthenticated", 401, "انتهت الجلسة. سجّل الدخول من جديد.");
  }
  if (user.role !== "admin") {
    throw new OwnerHrTrashError(
      "forbidden_not_protected_owner",
      403,
      "سلة المحذوفات والاستعادة محصورة حصريًا بالمالك المحمي.",
    );
  }
  const explicitOwner = await readExplicitOwner(client);
  if (!explicitOwner || explicitOwner.ownerUserId !== user.id) {
    throw new OwnerHrTrashError(
      "forbidden_not_protected_owner",
      403,
      "سلة المحذوفات والاستعادة محصورة حصريًا بالمالك المحمي.",
    );
  }
  return {
    ownerUserId: Number(user.id),
    ownerUsername: user.username,
    mode: "legacy",
  };
}

async function readLedgerOn(
  client: Pick<DbClient, "query">,
  s: string,
  forUpdate: boolean,
): Promise<StoredOwnerHrTrashLedger> {
  const lockSql = forUpdate ? "FOR UPDATE" : "";
  const { rows: [row] } = await client.query<{ value: unknown }>(
    `SELECT value FROM ${s}.hr_settings WHERE key = $1 ${lockSql}`,
    [OWNER_HR_TRASH_SETTING_KEY],
  );
  if (!row || !row.value) {
    return { version: 1, items: [] };
  }
  const parsed =
    typeof row.value === "string"
      ? (JSON.parse(row.value) as Partial<StoredOwnerHrTrashLedger>)
      : (row.value as Partial<StoredOwnerHrTrashLedger>);
  const items = Array.isArray(parsed?.items) ? [...parsed.items] : [];
  return { version: 1, items };
}

async function writeLedgerOn(
  client: DbClient,
  s: string,
  ledger: StoredOwnerHrTrashLedger,
  updatedBy: string,
): Promise<void> {
  await client.query(
    `INSERT INTO ${s}.hr_settings (key, value, description, updated_by, updated_at)
     VALUES ($1, $2::jsonb, $3, $4, clock_timestamp())
     ON CONFLICT (key) DO UPDATE
       SET value = EXCLUDED.value,
           description = EXCLUDED.description,
           updated_by = EXCLUDED.updated_by,
           updated_at = clock_timestamp()`,
    [
      OWNER_HR_TRASH_SETTING_KEY,
      JSON.stringify(ledger),
      "Owner 30-day HR soft-trash ledger without auto-purge",
      updatedBy,
    ],
  );
}

async function evaluateTrashImpactOn(
  client: DbClient,
  s: string,
  ownerUserId: number,
  ledger: StoredOwnerHrTrashLedger,
  entityKind: OwnerHrTrashEntityKind,
  entityId: number,
  lockRows: boolean,
): Promise<OwnerHrTrashImpactPreview> {
  const lockSql = lockRows ? "FOR UPDATE" : "FOR SHARE";
  const activeContractTrash = new Set(
    ledger.items
      .filter((i) => i.restoredAt === null && i.entityKind === "hr_contract")
      .map((i) => i.entityId),
  );
  const activeStaffTrash = new Set(
    ledger.items
      .filter((i) => i.restoredAt === null && i.entityKind === "hr_staff")
      .map((i) => i.entityId),
  );

  const blockers: Array<{ code: string; message: string }> = [];

  if (entityKind === "hr_contract") {
    const { rows: [contract] } = await client.query<{
      id: number;
      staff_id: number;
      contract_number: string;
      title: string;
      status: string;
      approved_at: Date | string | null;
      signed_at: Date | string | null;
      doctor_party_id: number | null;
    }>(
      `SELECT id, staff_id, contract_number, title, status, approved_at, signed_at, doctor_party_id
         FROM ${s}.hr_contracts
        WHERE id = $1
        ${lockSql}`,
      [entityId],
    );
    if (!contract) {
      throw new OwnerHrTrashError("contract_not_found", 404, "العقد المطلوب غير موجود.");
    }
    const { rows: [staff] } = await client.query<{ full_name: string; user_id: number | null }>(
      `SELECT full_name, user_id FROM ${s}.hr_staff WHERE id = $1`,
      [contract.staff_id],
    );

    if (activeContractTrash.has(entityId)) {
      blockers.push({
        code: "already_in_trash",
        message: "هذا العقد موجود بالفعل في سلة محذوفات المالك.",
      });
    }
    if (
      (contract.status !== "draft" && contract.status !== "under_review")
      || contract.approved_at !== null
      || contract.signed_at !== null
    ) {
      blockers.push({
        code: "approved_contract_must_archive",
        message:
          "العقود المعتمدة أو الموقّعة أو التاريخية لا تُنقل إلى سلة المحذوفات؛ استخدم إنهاء العقد أو الأرشفة لحفظ الأثر المالي والقانوني.",
      });
    }

    const { rows: addendaRows } = await client.query<{
      id: number;
      status: string;
      approved_at: Date | string | null;
    }>(
      `SELECT id, status, approved_at
         FROM ${s}.hr_contracts
        WHERE parent_contract_id = $1
        ORDER BY id ASC`,
      [entityId],
    );
    const nonDraftAddenda = addendaRows.filter(
      (a) => (a.status !== "draft" && a.status !== "under_review") || a.approved_at !== null,
    );
    if (nonDraftAddenda.length > 0) {
      blockers.push({
        code: "contract_has_approved_addenda",
        message: "يحتوي هذا العقد على ملاحق معتمدة؛ لا يمكن نقله إلى سلة المحذوفات.",
      });
    }

    const childDraftContractIds = addendaRows
      .map((a) => Number(a.id))
      .filter((id) => !activeContractTrash.has(id));

    return {
      entityKind: "hr_contract",
      entityId,
      entityLabel: `${contract.contract_number} — ${contract.title}${staff?.full_name ? ` (${staff.full_name})` : ""}`,
      eligible: blockers.length === 0,
      retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
      autoPurge: false,
      recommendedAlternative: blockers.length === 0 ? "none" : "archive_or_terminate",
      impactSnapshot: {
        staffId: Number(contract.staff_id),
        staffName: staff?.full_name ?? null,
        contractNumber: contract.contract_number,
        status: contract.status,
        linkedUserId: staff?.user_id === null || staff?.user_id === undefined ? null : Number(staff.user_id),
        linkedPartyId: contract.doctor_party_id === null ? null : Number(contract.doctor_party_id),
        childDraftContractIds,
      },
      blockers,
    };
  }

  // entityKind === "hr_staff"
  const { rows: [staff] } = await client.query<{
    id: number;
    full_name: string;
    job_title: string | null;
    work_status: string;
    user_id: number | null;
  }>(
    `SELECT id, full_name, job_title, work_status, user_id
       FROM ${s}.hr_staff
      WHERE id = $1
      ${lockSql}`,
    [entityId],
  );
  if (!staff) {
    throw new OwnerHrTrashError("staff_not_found", 404, "ملف الموظف المطلوب غير موجود.");
  }

  const { rows: [linkRegs] } = await client.query<{
    has_acc_links: boolean;
    has_party_links: boolean;
  }>(
    `SELECT to_regclass($1) IS NOT NULL AS has_acc_links,
            to_regclass($2) IS NOT NULL AS has_party_links`,
    [`${s}.hr_staff_account_links`, `${s}.hr_staff_party_links`],
  );

  const openAccUserIds: number[] = [];
  if (staff.user_id !== null) openAccUserIds.push(Number(staff.user_id));
  if (linkRegs?.has_acc_links) {
    const { rows } = await client.query<{ user_id: number }>(
      `SELECT user_id FROM ${s}.hr_staff_account_links WHERE staff_id = $1 AND closed_at IS NULL`,
      [entityId],
    );
    for (const r of rows) {
      if (!openAccUserIds.includes(Number(r.user_id))) openAccUserIds.push(Number(r.user_id));
    }
  }

  if (openAccUserIds.includes(ownerUserId)) {
    blockers.push({
      code: "protected_owner_immutable",
      message: "ملف المالك المحمي مصون ولا يجوز نقله إلى سلة المحذوفات.",
    });
  } else if (openAccUserIds.length > 0) {
    blockers.push({
      code: "staff_has_linked_account",
      message:
        "ملف الموظف مرتبط بحساب دخول قائم؛ استخدم «إنهاء الخدمة» أو «تعليق الدخول الأمني» لحفظ سجل الهوية والتدقيق.",
    });
  }

  if (activeStaffTrash.has(entityId)) {
    blockers.push({
      code: "already_in_trash",
      message: "ملف الموظف هذا موجود بالفعل في سلة محذوفات المالك.",
    });
  }

  let linkedPartyId: number | null = null;
  if (linkRegs?.has_party_links) {
    const { rows: [pl] } = await client.query<{ party_id: number }>(
      `SELECT party_id FROM ${s}.hr_staff_party_links WHERE staff_id = $1 AND closed_at IS NULL LIMIT 1`,
      [entityId],
    );
    if (pl) linkedPartyId = Number(pl.party_id);
  }

  const { rows: staffContracts } = await client.query<{
    id: number;
    status: string;
    approved_at: Date | string | null;
    signed_at: Date | string | null;
  }>(
    `SELECT id, status, approved_at, signed_at
       FROM ${s}.hr_contracts
      WHERE staff_id = $1
      ORDER BY id ASC`,
    [entityId],
  );
  const nonDraftContracts = staffContracts.filter(
    (c) =>
      !activeContractTrash.has(Number(c.id))
      && ((c.status !== "draft" && c.status !== "under_review")
        || c.approved_at !== null
        || c.signed_at !== null),
  );
  if (nonDraftContracts.length > 0) {
    blockers.push({
      code: "staff_has_approved_contracts",
      message:
        "يملك هذا الموظف عقودًا معتمدة أو تاريخية؛ لا يُنقل إلى سلة المحذوفات بل يُنهى تعاقده أو يُؤرشف.",
    });
  }

  const { rows: [counts] } = await client.query<{
    payroll_cnt: number;
    attendance_cnt: number;
    leave_cnt: number;
  }>(
    `SELECT
       (SELECT COUNT(*)::int FROM ${s}.hr_payroll_items WHERE staff_id = $1) AS payroll_cnt,
       (SELECT COUNT(*)::int FROM ${s}.hr_attendance_records WHERE staff_id = $1) AS attendance_cnt,
       (SELECT COUNT(*)::int FROM ${s}.hr_leave_requests WHERE staff_id = $1) AS leave_cnt`,
    [entityId],
  );
  if (Number(counts?.payroll_cnt ?? 0) > 0) {
    blockers.push({
      code: "staff_has_payroll_history",
      message: "يملك هذا الموظف بنود رواتب مسجّلة؛ يُمنع نقله إلى سلة المحذوفات حفاظًا على الدفاتر المالية.",
    });
  }
  if (Number(counts?.attendance_cnt ?? 0) > 0 || Number(counts?.leave_cnt ?? 0) > 0) {
    blockers.push({
      code: "staff_has_workforce_records",
      message: "يملك هذا الموظف سجلات حضور أو إجازات مسجّلة؛ استخدم إنهاء الخدمة بدل سلة المحذوفات.",
    });
  }

  if (linkedPartyId !== null) {
    const { rows: [partyActivity] } = await client.query<{
      payables_cnt: number;
      appts_cnt: number;
      visits_cnt: number;
      treatments_cnt: number;
    }>(
      `SELECT
         (SELECT COUNT(*)::int FROM ${s}.payables WHERE party_id = $1) AS payables_cnt,
         (SELECT COUNT(*)::int FROM ${s}.appointments WHERE doctor_id = $1) AS appts_cnt,
         (SELECT COUNT(*)::int FROM ${s}.visits WHERE doctor_id = $1) AS visits_cnt,
         (SELECT COUNT(*)::int FROM ${s}.treatments WHERE doctor_id = $1) AS treatments_cnt`,
      [linkedPartyId],
    );
    const totalPartyRefs =
      Number(partyActivity?.payables_cnt ?? 0)
      + Number(partyActivity?.appts_cnt ?? 0)
      + Number(partyActivity?.visits_cnt ?? 0)
      + Number(partyActivity?.treatments_cnt ?? 0);
    if (totalPartyRefs > 0) {
      blockers.push({
        code: "staff_party_has_financial_or_clinical_records",
        message:
          "الجهة المرتبطة بهذا الملف تملك معاملات مالية أو سريرية؛ لا يُسمح بالحذف بل يُستخدم الأرشيف أو إنهاء الخدمة.",
      });
    }
  }

  const childDraftContractIds = staffContracts
    .filter((c) => !activeContractTrash.has(Number(c.id)) && (c.status === "draft" || c.status === "under_review"))
    .map((c) => Number(c.id));

  return {
    entityKind: "hr_staff",
    entityId,
    entityLabel: `${staff.full_name}${staff.job_title ? ` (${staff.job_title})` : ""}`,
    eligible: blockers.length === 0,
    retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
    autoPurge: false,
    recommendedAlternative: blockers.length === 0 ? "none" : "archive_or_terminate",
    impactSnapshot: {
      staffId: entityId,
      staffName: staff.full_name,
      contractNumber: null,
      status: staff.work_status,
      linkedUserId: openAccUserIds[0] ?? null,
      linkedPartyId,
      childDraftContractIds,
    },
    blockers,
  };
}

export async function readOwnerHrTrashBinOn(
  pool: DbPool,
  options: {
    readonly legacySession?: SessionPayload | null;
    readonly canonicalSession?: VerifiedDurableSession | null;
    readonly schema?: string;
    readonly now?: Date;
  },
): Promise<OwnerHrTrashBinView> {
  const s = staffIdentitySchemaName(options.schema ?? "public");
  const nowMs = (options.now ?? new Date()).getTime();

  return withIsolation(pool, "READ COMMITTED", async (client) => {
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
      staffLifecycleLockKey(s),
    ]);
    const owner = await verifyProtectedOwnerOn(client, options, s);
    const ledger = await readLedgerOn(client, s, false);

    const activeContractTrash = new Set(
      ledger.items
        .filter((i) => i.restoredAt === null && i.entityKind === "hr_contract")
        .map((i) => i.entityId),
    );
    const activeStaffTrash = new Set(
      ledger.items
        .filter((i) => i.restoredAt === null && i.entityKind === "hr_staff")
        .map((i) => i.entityId),
    );

    const views = ledger.items
      .filter((i) => i.parentTrashId === null)
      .map((i) => toTrashItemView(i, nowMs));

    const activeItems = views
      .filter((i) => i.restoredAt === null)
      .sort((a, b) => Date.parse(b.trashedAt) - Date.parse(a.trashedAt));

    const restoredHistory = views
      .filter((i) => i.restoredAt !== null)
      .sort((a, b) => Date.parse(b.restoredAt!) - Date.parse(a.restoredAt!))
      .slice(0, 25);

    const { rows: draftContractRows } = await client.query<{
      id: number;
      contract_number: string;
      title: string;
      status: string;
      staff_id: number;
      staff_name: string;
    }>(
      `SELECT c.id, c.contract_number, c.title, c.status, c.staff_id, st.full_name AS staff_name
         FROM ${s}.hr_contracts c
         JOIN ${s}.hr_staff st ON st.id = c.staff_id
        WHERE c.status IN ('draft', 'under_review')
          AND c.approved_at IS NULL
          AND c.signed_at IS NULL
        ORDER BY c.id DESC
        LIMIT 100`,
    );

    const { rows: [accReg] } = await client.query<{ has_acc_links: boolean }>(
      `SELECT to_regclass($1) IS NOT NULL AS has_acc_links`,
      [`${s}.hr_staff_account_links`],
    );
    const { rows: staffRows } = await client.query<{
      id: number;
      full_name: string;
      job_title: string | null;
      department: string;
      work_status: string;
      user_id: number | null;
      open_link_user_id: number | null;
    }>(
      accReg?.has_acc_links
        ? `SELECT st.id, st.full_name, st.job_title, st.department, st.work_status, st.user_id,
                  (SELECT al.user_id FROM ${s}.hr_staff_account_links al WHERE al.staff_id = st.id AND al.closed_at IS NULL LIMIT 1) AS open_link_user_id
             FROM ${s}.hr_staff st
            ORDER BY st.id DESC
            LIMIT 100`
        : `SELECT st.id, st.full_name, st.job_title, st.department, st.work_status, st.user_id,
                  NULL::int AS open_link_user_id
             FROM ${s}.hr_staff st
            ORDER BY st.id DESC
            LIMIT 100`,
    );

    return {
      retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
      autoPurge: false,
      activeItems,
      restoredHistory,
      candidates: {
        draftContracts: draftContractRows
          .filter(
            (c) =>
              !activeContractTrash.has(Number(c.id))
              && !activeStaffTrash.has(Number(c.staff_id)),
          )
          .map((c) => ({
            id: Number(c.id),
            contractNumber: c.contract_number,
            title: c.title,
            status: c.status,
            staffId: Number(c.staff_id),
            staffName: c.staff_name,
          })),
        staffProfiles: staffRows
          .filter((st) => {
            if (activeStaffTrash.has(Number(st.id))) return false;
            const uid =
              st.open_link_user_id !== null
                ? Number(st.open_link_user_id)
                : st.user_id !== null
                  ? Number(st.user_id)
                  : null;
            return uid !== owner.ownerUserId;
          })
          .map((st) => ({
            id: Number(st.id),
            fullName: st.full_name,
            jobTitle: st.job_title ?? "",
            department: st.department,
            workStatus: st.work_status,
            hasLinkedAccount: st.user_id !== null || st.open_link_user_id !== null,
          })),
      },
    };
  });
}

export async function previewOwnerHrTrashMoveOn(
  pool: DbPool,
  input: {
    readonly entityKind: unknown;
    readonly entityId: unknown;
  },
  options: {
    readonly legacySession?: SessionPayload | null;
    readonly canonicalSession?: VerifiedDurableSession | null;
    readonly schema?: string;
  },
): Promise<OwnerHrTrashImpactPreview> {
  const s = staffIdentitySchemaName(options.schema ?? "public");

  return withIsolation(pool, "READ COMMITTED", async (client) => {
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
      staffLifecycleLockKey(s),
    ]);
    const owner = await verifyProtectedOwnerOn(client, options, s);
    const entityKind = parseEntityKind(input.entityKind);
    const entityId = posInt(input.entityId);
    if (!entityId) {
      throw new OwnerHrTrashError("invalid_entity_id", 400, "معرّف السجل المطلوب معاينته غير صالح.");
    }
    const ledger = await readLedgerOn(client, s, false);
    return evaluateTrashImpactOn(client, s, owner.ownerUserId, ledger, entityKind, entityId, false);
  });
}

export async function moveHrEntityToOwnerTrashOn(
  pool: DbPool,
  input: {
    readonly entityKind: unknown;
    readonly entityId: unknown;
    readonly reason: unknown;
  },
  options: {
    readonly legacySession?: SessionPayload | null;
    readonly canonicalSession?: VerifiedDurableSession | null;
    readonly schema?: string;
    readonly now?: Date;
  },
): Promise<{
  readonly ok: true;
  readonly item: OwnerHrTrashItemView;
  readonly summaryAr: string;
}> {
  const s = staffIdentitySchemaName(options.schema ?? "public");
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const expiresIso = new Date(now.getTime() + OWNER_HR_TRASH_RETENTION_DAYS * MS_PER_DAY).toISOString();

  return withIsolation(pool, "READ COMMITTED", async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
      staffLifecycleLockKey(s),
    ]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('owner-hr-trash-v1', 0))");

    const owner = await verifyProtectedOwnerOn(client, options, s);
    const entityKind = parseEntityKind(input.entityKind);
    const entityId = posInt(input.entityId);
    if (!entityId) {
      throw new OwnerHrTrashError("invalid_entity_id", 400, "معرّف السجل المطلوب نقله إلى السلة غير صالح.");
    }
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      throw new OwnerHrTrashError(
        "invalid_reason",
        400,
        "أدخل سببًا توثيقيًا لنقل السجل إلى سلة المحذوفات (3 إلى 500 حرف).",
      );
    }
    const ledger = await readLedgerOn(client, s, true);
    const impact = await evaluateTrashImpactOn(
      client,
      s,
      owner.ownerUserId,
      ledger,
      entityKind,
      entityId,
      true,
    );

    if (!impact.eligible) {
      const first = impact.blockers[0]!;
      const status = first.code === "protected_owner_immutable" ? 403 : 409;
      throw new OwnerHrTrashError(first.code, status, first.message);
    }

    if (owner.mode === "canonical" && (!options.canonicalSession || !revalidateVerifiedDurableSession(options.canonicalSession))) {
      throw new OwnerHrTrashError("unauthenticated", 401, "انتهت الجلسة أثناء التنفيذ.");
    }

    const trashId = randomUUID();
    const primaryItem: StoredOwnerHrTrashItem = {
      trashId,
      parentTrashId: null,
      entityKind,
      entityId,
      entityLabel: impact.entityLabel,
      preTrashStatus: impact.impactSnapshot.status,
      linkedUserId: impact.impactSnapshot.linkedUserId,
      linkedPartyId: impact.impactSnapshot.linkedPartyId,
      trashedAt: nowIso,
      expiresAt: expiresIso,
      trashedByUserId: owner.ownerUserId,
      trashedByUsername: owner.ownerUsername,
      reason,
      impactSnapshot: impact.impactSnapshot,
      restoredAt: null,
      restoredByUserId: null,
      restoredByUsername: null,
      restoreReason: null,
      expiredOverrideUsed: false,
    };

    ledger.items.push(primaryItem);

    for (const childContractId of impact.impactSnapshot.childDraftContractIds) {
      ledger.items.push({
        trashId: randomUUID(),
        parentTrashId: trashId,
        entityKind: "hr_contract",
        entityId: childContractId,
        entityLabel: `مسودة عقد تابعة #${childContractId}`,
        preTrashStatus: "draft",
        linkedUserId: impact.impactSnapshot.linkedUserId,
        linkedPartyId: impact.impactSnapshot.linkedPartyId,
        trashedAt: nowIso,
        expiresAt: expiresIso,
        trashedByUserId: owner.ownerUserId,
        trashedByUsername: owner.ownerUsername,
        reason,
        impactSnapshot: {
          staffId: impact.impactSnapshot.staffId,
          staffName: impact.impactSnapshot.staffName,
          contractNumber: null,
          status: "draft",
          linkedUserId: impact.impactSnapshot.linkedUserId,
          linkedPartyId: impact.impactSnapshot.linkedPartyId,
          childDraftContractIds: [],
        },
        restoredAt: null,
        restoredByUserId: null,
        restoredByUsername: null,
        restoreReason: null,
        expiredOverrideUsed: false,
      });
    }

    await writeLedgerOn(client, s, ledger, owner.ownerUsername);

    await insertAuditRow(
      client,
      {
        action: "owner.trash.move",
        entity: entityKind,
        entityId: String(entityId),
        entityLabel: impact.entityLabel,
        actor: owner.ownerUsername,
        actorRole: "admin",
        details: {
          trashId,
          entityKind,
          entityId,
          trashedAt: nowIso,
          expiresAt: expiresIso,
          retentionDays: OWNER_HR_TRASH_RETENTION_DAYS,
          autoPurge: false,
          linkedUserId: impact.impactSnapshot.linkedUserId,
          linkedPartyId: impact.impactSnapshot.linkedPartyId,
          childDraftContractIds: impact.impactSnapshot.childDraftContractIds,
          reason,
        },
      },
      s,
    );

    return {
      ok: true,
      item: toTrashItemView(primaryItem, now.getTime()),
      summaryAr: `نُقل السجل «${impact.entityLabel}» (#${entityId}) إلى سلة محذوفات المالك مع الاحتفاظ بمعرّفه الأصلي وروابطه ومهلة استعادة ${OWNER_HR_TRASH_RETENTION_DAYS} يومًا دون مسح تلقائي.`,
    };
  });
}

export async function restoreHrEntityFromOwnerTrashOn(
  pool: DbPool,
  input: {
    readonly trashId: unknown;
    readonly reason: unknown;
    readonly allowExpiredOverride?: unknown;
  },
  options: {
    readonly legacySession?: SessionPayload | null;
    readonly canonicalSession?: VerifiedDurableSession | null;
    readonly schema?: string;
    readonly now?: Date;
  },
): Promise<{
  readonly ok: true;
  readonly item: OwnerHrTrashItemView;
  readonly restoredEntityKind: OwnerHrTrashEntityKind;
  readonly restoredEntityId: number;
  readonly summaryAr: string;
}> {
  const s = staffIdentitySchemaName(options.schema ?? "public");
  const allowExpiredOverride = input.allowExpiredOverride === true;
  const now = options.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  return withIsolation(pool, "READ COMMITTED", async (client) => {
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
      staffLifecycleLockKey(s),
    ]);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('owner-hr-trash-v1', 0))");

    const owner = await verifyProtectedOwnerOn(client, options, s);
    const trashId = typeof input.trashId === "string" ? input.trashId.trim() : "";
    if (!trashId || trashId.length > 100) {
      throw new OwnerHrTrashError("invalid_trash_id", 400, "معرّف عنصر سلة المحذوفات غير صالح.");
    }
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      throw new OwnerHrTrashError(
        "invalid_reason",
        400,
        "أدخل سببًا توثيقيًا لاستعادة السجل من سلة المحذوفات (3 إلى 500 حرف).",
      );
    }
    const ledger = await readLedgerOn(client, s, true);

    const target = ledger.items.find((i) => i.trashId === trashId && i.parentTrashId === null);
    if (!target) {
      throw new OwnerHrTrashError("trash_item_not_found", 404, "العنصر المطلوب غير موجود في سلة المحذوفات.");
    }
    if (target.restoredAt !== null) {
      throw new OwnerHrTrashError("trash_item_already_restored", 409, "تمت استعادة هذا العنصر مسبقًا.");
    }

    const isExpired = nowMs > Date.parse(target.expiresAt);
    if (isExpired && !allowExpiredOverride) {
      throw new OwnerHrTrashError(
        "trash_window_expired",
        409,
        `انتهت مهلة الاستعادة العادية (${OWNER_HR_TRASH_RETENTION_DAYS} يومًا)؛ السجل محفوظ بلا مسح تلقائي ويتطلب تأكيد استعادة استثنائية من المالك.`,
      );
    }

    if (target.entityKind === "hr_contract") {
      const { rows: [contract] } = await client.query<{ id: number; staff_id: number }>(
        `SELECT id, staff_id FROM ${s}.hr_contracts WHERE id = $1 FOR UPDATE`,
        [target.entityId],
      );
      if (!contract) {
        throw new OwnerHrTrashError("contract_not_found", 404, "تعذّر العثور على صف العقد الأصلي لاستعادته.");
      }
      const staffStillInTrash = ledger.items.some(
        (i) =>
          i.restoredAt === null
          && i.entityKind === "hr_staff"
          && i.entityId === Number(contract.staff_id),
      );
      if (staffStillInTrash) {
        throw new OwnerHrTrashError(
          "parent_staff_in_trash",
          409,
          "ملف الموظف التابع له هذا العقد موجود في سلة المحذوفات؛ استعد ملف الموظف أولًا.",
        );
      }
    } else {
      const { rows: [staff] } = await client.query<{ id: number }>(
        `SELECT id FROM ${s}.hr_staff WHERE id = $1 FOR UPDATE`,
        [target.entityId],
      );
      if (!staff) {
        throw new OwnerHrTrashError("staff_not_found", 404, "تعذّر العثور على صف الموظف الأصلي لاستعادته.");
      }
    }

    if (owner.mode === "canonical" && (!options.canonicalSession || !revalidateVerifiedDurableSession(options.canonicalSession))) {
      throw new OwnerHrTrashError("unauthenticated", 401, "انتهت الجلسة أثناء التنفيذ.");
    }

    target.restoredAt = nowIso;
    target.restoredByUserId = owner.ownerUserId;
    target.restoredByUsername = owner.ownerUsername;
    target.restoreReason = reason;
    target.expiredOverrideUsed = isExpired;

    for (const child of ledger.items) {
      if (child.parentTrashId === target.trashId && child.restoredAt === null) {
        child.restoredAt = nowIso;
        child.restoredByUserId = owner.ownerUserId;
        child.restoredByUsername = owner.ownerUsername;
        child.restoreReason = reason;
        child.expiredOverrideUsed = isExpired;
      }
    }

    await writeLedgerOn(client, s, ledger, owner.ownerUsername);

    await insertAuditRow(
      client,
      {
        action: "owner.trash.restore",
        entity: target.entityKind,
        entityId: String(target.entityId),
        entityLabel: target.entityLabel,
        actor: owner.ownerUsername,
        actorRole: "admin",
        details: {
          trashId: target.trashId,
          entityKind: target.entityKind,
          entityId: target.entityId,
          preservedOriginalId: target.entityId,
          linkedUserId: target.linkedUserId,
          linkedPartyId: target.linkedPartyId,
          expiredOverrideUsed: isExpired,
          reason,
        },
      },
      s,
    );

    return {
      ok: true,
      item: toTrashItemView(target, nowMs),
      restoredEntityKind: target.entityKind,
      restoredEntityId: target.entityId,
      summaryAr: `تمت استعادة السجل «${target.entityLabel}» بمعرّفه الأصلي (#${target.entityId}) وكافة روابطه بنجاح.`,
    };
  });
}

// ─── HTTP Route Handlers ──────────────────────────────────────────────────────

function jsonResponse(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

export async function handleOwnerHrTrashGet(): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") {
    return jsonResponse({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  }
  await ensureSchema();

  if (selected.kind === "canonical") {
    try {
      const bin = await readOwnerHrTrashBinOn(getPool(), { canonicalSession: selected.handle });
      return jsonResponse(bin);
    } catch (error) {
      if (error instanceof OwnerHrTrashError) {
        return jsonResponse({ code: error.code, message: error.message }, error.status);
      }
      const refusal = staffAdmissionRefusal(error);
      if (refusal) return jsonResponse({ code: refusal.code, message: refusal.message }, refusal.status);
      return jsonResponse({ message: "تعذّر تحميل سلة محذوفات المالك." }, 500);
    }
  }

  if ((await currentStaffEntryMode()) === "canonical") {
    return jsonResponse(
      {
        code: "canonical_session_required",
        message: "سلة محذوفات المالك تتطلب جلسة الهوية الموحّدة المختومة.",
      },
      403,
    );
  }

  const session = await requireSession();
  if (!session) {
    return jsonResponse({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  }

  try {
    const bin = await readOwnerHrTrashBinOn(getPool(), { legacySession: session });
    return jsonResponse(bin);
  } catch (error) {
    if (error instanceof OwnerHrTrashError) {
      return jsonResponse({ code: error.code, message: error.message }, error.status);
    }
    return jsonResponse({ message: "تعذّر تحميل سلة محذوفات المالك." }, 500);
  }
}

export async function handleOwnerHrTrashPost(request: Request): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") {
    return jsonResponse({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
  }

  await ensureSchema();

  // Enforce Protected Owner authorization BEFORE parsing or validating the request body (TD-04)
  let legacySession: SessionPayload | null = null;
  if (selected.kind === "canonical") {
    try {
      await withIsolation(getPool(), "READ COMMITTED", async (client) => {
        await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
          staffLifecycleLockKey("public"),
        ]);
        await verifyProtectedOwnerOn(client, { canonicalSession: selected.handle }, "public");
      });
    } catch (error) {
      if (error instanceof OwnerHrTrashError) {
        return jsonResponse({ code: error.code, message: error.message }, error.status);
      }
      const refusal = staffAdmissionRefusal(error);
      if (refusal) return jsonResponse({ code: refusal.code, message: refusal.message }, refusal.status);
      return jsonResponse({ message: "تعذّر التحقق من صلاحية المالك المحمي." }, 500);
    }
  } else {
    if ((await currentStaffEntryMode()) === "canonical") {
      return jsonResponse(
        {
          code: "canonical_session_required",
          message: "سلة محذوفات المالك تتطلب جلسة الهوية الموحّدة المختومة.",
        },
        403,
      );
    }
    legacySession = await requireSession();
    if (!legacySession) {
      return jsonResponse({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
    }
    if (legacySession.role !== "admin") {
      return jsonResponse(
        {
          code: "forbidden_not_protected_owner",
          message: "سلة المحذوفات والاستعادة محصورة حصريًا بالمالك المحمي.",
        },
        403,
      );
    }
    try {
      await withIsolation(getPool(), "READ COMMITTED", async (client) => {
        await client.query("SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))", [
          staffLifecycleLockKey("public"),
        ]);
        await verifyProtectedOwnerOn(client, { legacySession }, "public");
      });
    } catch (error) {
      if (error instanceof OwnerHrTrashError) {
        return jsonResponse({ code: error.code, message: error.message }, error.status);
      }
      return jsonResponse({ message: "تعذّر التحقق من صلاحية المالك المحمي." }, 500);
    }
  }

  let body: unknown;
  try {
    body = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
  } catch (error) {
    const bounded = bodyErrorResponse(error);
    if (bounded) return bounded;
    return jsonResponse({ code: "invalid_json", message: "تعذّر قراءة بيانات الطلب." }, 400);
  }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ code: "invalid_body", message: "بيانات الطلب غير صالحة." }, 400);
  }
  const source = body as Record<string, unknown>;
  const operation = source.operation;

  const runOperation = async (opts: {
    legacySession?: SessionPayload | null;
    canonicalSession?: VerifiedDurableSession | null;
  }) => {
    if (operation === "preview") {
      return previewOwnerHrTrashMoveOn(
        getPool(),
        { entityKind: source.entityKind, entityId: source.entityId },
        opts,
      );
    }
    if (operation === "trash") {
      return moveHrEntityToOwnerTrashOn(
        getPool(),
        { entityKind: source.entityKind, entityId: source.entityId, reason: source.reason },
        opts,
      );
    }
    if (operation === "restore") {
      return restoreHrEntityFromOwnerTrashOn(
        getPool(),
        {
          trashId: source.trashId,
          reason: source.reason,
          allowExpiredOverride: source.allowExpiredOverride,
        },
        opts,
      );
    }
    throw new OwnerHrTrashError(
      "invalid_operation",
      400,
      "العملية المطلوبة يجب أن تكون preview أو trash أو restore.",
    );
  };

  if (selected.kind === "canonical") {
    try {
      const result = await runOperation({ canonicalSession: selected.handle });
      return jsonResponse(result);
    } catch (error) {
      if (error instanceof OwnerHrTrashError) {
        return jsonResponse({ code: error.code, message: error.message }, error.status);
      }
      const refusal = staffAdmissionRefusal(error);
      if (refusal) return jsonResponse({ code: refusal.code, message: refusal.message }, refusal.status);
      return jsonResponse({ message: "تعذّر تنفيذ عملية سلة المحذوفات." }, 500);
    }
  }

  try {
    const result = await runOperation({ legacySession });
    return jsonResponse(result);
  } catch (error) {
    if (error instanceof OwnerHrTrashError) {
      return jsonResponse({ code: error.code, message: error.message }, error.status);
    }
    return jsonResponse({ message: "تعذّر تنفيذ عملية سلة المحذوفات." }, 500);
  }
}
