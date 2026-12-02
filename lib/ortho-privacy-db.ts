import { readExplicitOwner } from "./verified-owner-binding";
import crypto from "node:crypto";
import * as dbMod from "./db";
import type { SessionPayload as SessionInfo } from "./auth";
import {
  OWNER_ONLY_PERMISSIONS,
  canManagePermissionRule,
  evaluateAllOrthoPermissions,
  evaluateFieldOperationMatrix,
  type EvaluatedFieldAccess,
  type OrthoEvalContext,
  type OrthoPermissionDelegation,
  type OrthoPermissionEffect,
  type OrthoPermissionKey,
  type OrthoPermissionRule,
  type OrthoProtectedFieldId,
  type OrthoScopeType,
  type OrthoSubjectType,
} from "./orthocore/orthoPermissions";
import type { UserRole } from "./orthocore/types";

function mapClinicRoleToOrthoRole(role: string): UserRole {
  if (role === "admin") return "admin";
  if (role === "doctor") return "doctor";
  if (role === "assistant") return "assistant";
  return "reception";
}

function tryGetDb() {
  try {
    const getPool = "getPool" in dbMod && typeof dbMod.getPool === "function" ? dbMod.getPool : null;
    const ensureSchema = "ensureSchema" in dbMod && typeof dbMod.ensureSchema === "function" ? dbMod.ensureSchema : null;
    if (!getPool || !ensureSchema) return null;
    return { getPool, ensureSchema };
  } catch {
    return null;
  }
}

/**
 * Ensures migrations (including 0095_ortho_privacy_permissions.sql) are applied via `db.ensureSchema()`.
 * Zero runtime DDL inside request handlers.
 */
export async function ensureOrthoPrivacySchema(): Promise<boolean> {
  const db = tryGetDb();
  if (!db) return false;
  await db.ensureSchema();
  return true;
}

export async function lookupUserOwnership(userKey: string | number): Promise<{
  found: boolean;
  id: string;
  username: string;
  role: UserRole;
  isOwner: boolean;
}> {
  if (!(await ensureOrthoPrivacySchema())) {
    return { found: false, id: String(userKey), username: String(userKey), role: "reception", isOwner: false };
  }
  const pool = dbMod.getPool();
  const keyStr = String(userKey).trim();
  const asInt = /^\d+$/.test(keyStr) ? Number(keyStr) : -1;
  const { rows } = await pool.query<{
    id: number;
    username: string;
    role: string;
    is_active: boolean;
  }>(
    `SELECT id, username, role, is_active
       FROM users
      WHERE id = $1 OR ($1 = -1 AND LOWER(username) = LOWER($2))
      LIMIT 1`,
    [asInt, keyStr],
  );
  if (!rows[0]) {
    return { found: false, id: keyStr, username: keyStr, role: "reception", isOwner: false };
  }
  return {
    found: true,
    id: String(rows[0].id),
    username: rows[0].username,
    role: mapClinicRoleToOrthoRole(rows[0].role),
    isOwner: rows[0].is_active && rows[0].role === "admin" && (await readExplicitOwner(pool))?.ownerUserId === rows[0].id,
  };
}

export async function isSessionTrueOwner(session: SessionInfo): Promise<boolean> {
  if (session.role !== "admin") return false;
  if (!Number.isSafeInteger(session.userId) || Number(session.userId) <= 0) return false;
  const info = await lookupUserOwnership(Number(session.userId));
  return info.found && info.isOwner && info.username.toLowerCase() === session.username.toLowerCase();
}

export async function listActiveOrthoRules(): Promise<OrthoPermissionRule[]> {
  if (!(await ensureOrthoPrivacySchema())) return [];
  const pool = dbMod.getPool();
  const { rows } = await pool.query<{
    id: string;
    subject_type: OrthoSubjectType;
    subject_key: string;
    permission_key: OrthoPermissionKey;
    effect: OrthoPermissionEffect;
    scope_type: OrthoScopeType;
    scope_value: string | null;
    expires_at: string | Date | null;
    reason: string;
    created_by: string;
    granted_by_is_owner?: boolean;
    created_at: string | Date;
    revoked_at: string | Date | null;
    revoked_by: string | null;
  }>(`SELECT * FROM ortho_permission_rules WHERE revoked_at IS NULL ORDER BY created_at DESC`);
  return rows.map((r) => ({
    id: r.id,
    subjectType: r.subject_type,
    subjectKey: r.subject_key,
    permissionKey: r.permission_key,
    effect: r.effect,
    scopeType: r.scope_type,
    scopeValue: r.scope_value ?? null,
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    reason: r.reason || "",
    grantedBy: r.created_by,
    grantedByRole: "admin" as UserRole,
    grantedByIsOwner: r.granted_by_is_owner !== false,
    createdAt: new Date(r.created_at).toISOString(),
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    revokedBy: r.revoked_by ?? null,
  }));
}

export async function listAllOrthoRules(limit = 300): Promise<OrthoPermissionRule[]> {
  if (!(await ensureOrthoPrivacySchema())) return [];
  const pool = dbMod.getPool();
  const { rows } = await pool.query<{
    id: string;
    subject_type: OrthoSubjectType;
    subject_key: string;
    permission_key: OrthoPermissionKey;
    effect: OrthoPermissionEffect;
    scope_type: OrthoScopeType;
    scope_value: string | null;
    expires_at: string | Date | null;
    reason: string;
    created_by: string;
    granted_by_is_owner?: boolean;
    created_at: string | Date;
    revoked_at: string | Date | null;
    revoked_by: string | null;
  }>(`SELECT * FROM ortho_permission_rules ORDER BY created_at DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({
    id: r.id,
    subjectType: r.subject_type,
    subjectKey: r.subject_key,
    permissionKey: r.permission_key,
    effect: r.effect,
    scopeType: r.scope_type,
    scopeValue: r.scope_value ?? null,
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    reason: r.reason || "",
    grantedBy: r.created_by,
    grantedByRole: "admin" as UserRole,
    grantedByIsOwner: r.granted_by_is_owner !== false,
    createdAt: new Date(r.created_at).toISOString(),
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    revokedBy: r.revoked_by ?? null,
  }));
}

export async function listActiveOrthoDelegations(): Promise<OrthoPermissionDelegation[]> {
  if (!(await ensureOrthoPrivacySchema())) return [];
  const pool = dbMod.getPool();
  const { rows } = await pool.query<{
    id: string;
    delegate_user_id: string;
    allowed_permission_keys_json: string;
    allowed_branches_json: string;
    allowed_doctors_json?: string;
    allowed_cases_json?: string;
    expires_at: string | Date | null;
    reason: string;
    granted_by: string;
    created_by_is_owner?: boolean;
    granted_at: string | Date;
    revoked_at: string | Date | null;
    revoked_by?: string | null;
  }>(`SELECT * FROM ortho_permission_delegations WHERE revoked_at IS NULL ORDER BY granted_at DESC`);
  return rows.map((r) => ({
    id: r.id,
    delegateUserId: r.delegate_user_id,
    allowedPermissionKeys: JSON.parse(r.allowed_permission_keys_json || "[]") as OrthoPermissionKey[],
    allowedBranches: JSON.parse(r.allowed_branches_json || "[]") as string[],
    allowedDoctors: JSON.parse(r.allowed_doctors_json || "[]") as string[],
    allowedCases: JSON.parse(r.allowed_cases_json || "[]") as string[],
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
    reason: r.reason || "",
    grantedBy: r.granted_by,
    createdByIsOwner: r.created_by_is_owner !== false,
    createdAt: new Date(r.granted_at).toISOString(),
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    revokedBy: r.revoked_by ?? null,
  }));
}

export async function listOrthoPrivacyAuditLogs(limit = 120) {
  if (!(await ensureOrthoPrivacySchema())) return [];
  const pool = dbMod.getPool();
  const { rows } = await pool.query<{
    id: string;
    timestamp: string | Date;
    actor_id: string;
    actor_name: string;
    actor_role: string;
    action: string;
    subject_type: string;
    subject_key: string;
    permission_key: string;
    scope_type: string;
    scope_value: string | null;
    reason: string;
    details: string;
  }>(`SELECT * FROM ortho_permission_audit_logs ORDER BY timestamp DESC LIMIT $1`, [limit]);
  return rows.map((r) => ({
    id: r.id,
    timestamp: new Date(r.timestamp).toISOString(),
    actor_id: r.actor_id,
    actor_name: r.actor_name,
    actor_role: mapClinicRoleToOrthoRole(r.actor_role),
    action: r.action,
    subject_type: r.subject_type,
    subject_key: r.subject_key,
    permission_key: r.permission_key,
    scope_type: r.scope_type,
    scope_value: r.scope_value,
    reason: r.reason,
    details: r.details,
  }));
}

export async function logOrthoPrivacyAudit(entry: {
  actorId: string;
  actorName: string;
  actorRole: string;
  action: string;
  subjectType?: string;
  subjectKey?: string;
  permissionKey?: string;
  scopeType?: string;
  scopeValue?: string | null;
  reason?: string;
  details?: string;
}) {
  if (!(await ensureOrthoPrivacySchema())) return;
  const pool = dbMod.getPool();
  const id = `opa-${crypto.randomUUID()}`;
  await pool.query(
    `INSERT INTO ortho_permission_audit_logs
       (id, actor_id, actor_name, actor_role, action, subject_type, subject_key, permission_key, scope_type, scope_value, reason, details)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      id,
      entry.actorId,
      entry.actorName,
      entry.actorRole,
      entry.action,
      entry.subjectType ?? "",
      entry.subjectKey ?? "",
      entry.permissionKey ?? "",
      entry.scopeType ?? "global",
      entry.scopeValue ?? null,
      entry.reason ?? "",
      entry.details ?? "",
    ],
  );
}

export async function resolveSessionOrthoPermissions(
  session: SessionInfo,
  scope?: {
    patientId?: string;
    caseId?: string;
    caseNumber?: string;
    doctorName?: string;
    branchId?: string;
    section?: string;
    tab?: string;
    field?: string;
    operation?: string;
  },
): Promise<{
  permissions: Record<OrthoPermissionKey, boolean>;
  fieldMatrix: Record<OrthoProtectedFieldId, EvaluatedFieldAccess>;
  isOwner: boolean;
  canManagePrivacy: boolean;
  blindEntryMode: boolean;
  activeDelegation?: OrthoPermissionDelegation;
  rules: OrthoPermissionRule[];
}> {
  const [rules, delegations, isOwner] = await Promise.all([
    listActiveOrthoRules(),
    listActiveOrthoDelegations(),
    isSessionTrueOwner(session),
  ]);
  const orthoRole = mapClinicRoleToOrthoRole(session.role);
  const userIdStr = String(session.userId);
  const evalCtx: OrthoEvalContext = {
    userId: userIdStr,
    username: session.username,
    role: orthoRole,
    isOwner,
    patientId: scope?.patientId,
    caseNumber: scope?.caseNumber ?? scope?.caseId,
    doctorName: scope?.doctorName,
    branch: scope?.branchId,
    section: scope?.section,
    tab: scope?.tab,
    field: scope?.field,
    operation: scope?.operation,
  };
  const permissions = evaluateAllOrthoPermissions(rules, evalCtx);
  const fieldMatrix = evaluateFieldOperationMatrix(rules, evalCtx);
  const now = Date.now();
  const activeDelegation = delegations.find(
    (d) =>
      (d.delegateUserId === userIdStr || d.delegateUserId.toLowerCase() === session.username.toLowerCase()) &&
      !d.revokedAt &&
      (!d.expiresAt || new Date(d.expiresAt).getTime() > now),
  );
  const canManagePrivacy = isOwner || Boolean(activeDelegation);
  const blindEntryMode = !isOwner && Boolean(permissions["ortho.data.blind_create"]) && !permissions["ortho.data.read"];
  return { permissions, fieldMatrix, isOwner, canManagePrivacy, blindEntryMode, activeDelegation, rules };
}

/**
 * Resolves contextual attributes (branch, doctorName, caseNumber) when a rule targets `case` or `patient`,
 * so server-side delegation checks verify actual case ownership/branch/doctor instead of trusting scope strings alone.
 */
async function resolveTargetCaseScopeMetadata(
  scopeType: OrthoScopeType,
  scopeValue: string | null | undefined,
): Promise<{ caseBranch: string | null; caseDoctor: string | null; caseNumber: string | null }> {
  if (!scopeValue || (scopeType !== "case" && scopeType !== "patient")) {
    return { caseBranch: null, caseDoctor: null, caseNumber: null };
  }
  if (!(await ensureOrthoPrivacySchema())) {
    return { caseBranch: null, caseDoctor: null, caseNumber: null };
  }
  const pool = dbMod.getPool();
  const val = scopeValue.trim();
  const numVal = /^\d+$/.test(val) ? Number(val) : -1;
  const { rows } = await pool.query<{
    id: number;
    responsible_doctor_name: string | null;
    workspace_json: string | Record<string, unknown> | null;
  }>(
    `SELECT c.id, u.display_name AS responsible_doctor_name, w.workspace_json::text AS workspace_json
       FROM ortho_cases c
       LEFT JOIN users u ON u.id = c.responsible_doctor_id
       LEFT JOIN ortho_case_workspaces w ON w.case_id = c.id
      WHERE c.id = $1 OR c.patient_id = $1 OR w.workspace_json::text LIKE $2
      ORDER BY c.id DESC
      LIMIT 1`,
    [numVal, `%${val.replace(/[%_]/g, "")}%`],
  ).catch(() => ({ rows: [] as Array<{ id: number; responsible_doctor_name: string | null; workspace_json: string | Record<string, unknown> | null }> }));

  if (!rows[0]) {
    return { caseBranch: "main", caseDoctor: null, caseNumber: scopeType === "case" ? val : null };
  }
  try {
    const rawJson = rows[0].workspace_json;
    const parsed = (typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson ?? {}) as {
      branchId?: string;
      assignedDoctor?: string;
      caseNumber?: string;
    };
    return {
      caseBranch: parsed.branchId || "main",
      caseDoctor: rows[0].responsible_doctor_name || parsed.assignedDoctor || null,
      caseNumber: parsed.caseNumber || (scopeType === "case" ? val : `ORT-${rows[0].id}`),
    };
  } catch {
    return {
      caseBranch: "main",
      caseDoctor: rows[0].responsible_doctor_name || null,
      caseNumber: scopeType === "case" ? val : `ORT-${rows[0].id}`,
    };
  }
}

export async function canSessionManagePermissionKey(
  session: SessionInfo,
  permissionKey: OrthoPermissionKey,
  targetSubjectType: OrthoSubjectType,
  targetSubjectKey: string,
  scopeType: OrthoScopeType = "global",
  scopeValue: string | null = null,
): Promise<{ allowed: boolean; isOwner: boolean; message?: string }> {
  const [isOwner, delegations, targetUser, caseMeta] = await Promise.all([
    isSessionTrueOwner(session),
    listActiveOrthoDelegations(),
    targetSubjectType === "user" ? lookupUserOwnership(targetSubjectKey) : Promise.resolve(null),
    resolveTargetCaseScopeMetadata(scopeType, scopeValue),
  ]);

  const check = canManagePermissionRule(
    {
      userId: String(session.userId),
      username: session.username,
      role: mapClinicRoleToOrthoRole(session.role),
      isOwner,
    },
    {
      subjectType: targetSubjectType,
      subjectKey: targetSubjectKey,
      targetUserRole: targetUser?.role,
      targetUserIsOwner: targetUser?.isOwner ?? false,
      permissionKey,
      scopeType,
      scopeValue,
      caseBranch: caseMeta.caseBranch,
      caseDoctor: caseMeta.caseDoctor,
      caseNumber: caseMeta.caseNumber,
    },
    delegations,
  );

  if (!check.ok) {
    return { allowed: false, isOwner, message: check.message };
  }
  return { allowed: true, isOwner };
}

export async function createOrthoPermissionRuleDb(input: {
  subjectType: OrthoSubjectType;
  subjectKey: string;
  permissionKey: OrthoPermissionKey;
  effect: OrthoPermissionEffect;
  scopeType: OrthoScopeType;
  scopeValue?: string | null;
  expiresAt?: string | null;
  reason: string;
  createdBy: string;
  grantedByIsOwner?: boolean;
}): Promise<string> {
  await ensureOrthoPrivacySchema();
  const pool = dbMod.getPool();
  const id = `opr-${crypto.randomUUID()}`;
  await pool.query(
    `INSERT INTO ortho_permission_rules
       (id, subject_type, subject_key, permission_key, effect, scope_type, scope_value, expires_at, reason, created_by, granted_by_is_owner)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      id,
      input.subjectType,
      input.subjectKey,
      input.permissionKey,
      input.effect,
      input.scopeType,
      input.scopeValue ?? null,
      input.expiresAt ?? null,
      input.reason,
      input.createdBy,
      input.grantedByIsOwner === true,
    ],
  );
  return id;
}

export async function revokeOrthoPermissionRuleDb(
  ruleId: string,
  session: SessionInfo,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  await ensureOrthoPrivacySchema();
  const pool = dbMod.getPool();
  const { rows } = await pool.query<{
    id: string;
    subject_type: OrthoSubjectType;
    subject_key: string;
    permission_key: OrthoPermissionKey;
    scope_type: OrthoScopeType;
    scope_value: string | null;
    granted_by_is_owner?: boolean;
    revoked_at: string | Date | null;
  }>(`SELECT * FROM ortho_permission_rules WHERE id = $1 LIMIT 1`, [ruleId]);

  const rule = rows[0];
  if (!rule || rule.revoked_at) {
    return { ok: false, status: 404, message: "القاعدة غير موجودة أو ملغاة مسبقًا." };
  }

  const isOwner = await isSessionTrueOwner(session);
  if (!isOwner && rule.granted_by_is_owner !== false) {
    return {
      ok: false,
      status: 403,
      message: "لا يجوز للمدير أو المفوَّض إلغاء قاعدة صلاحية وضعها المالك الحقيقي.",
    };
  }

  if (!isOwner) {
    const gate = await canSessionManagePermissionKey(
      session,
      rule.permission_key,
      rule.subject_type,
      rule.subject_key,
      rule.scope_type,
      rule.scope_value,
    );
    if (!gate.allowed) {
      return { ok: false, status: 403, message: gate.message || "خارج نطاق التفويض." };
    }
  }

  await pool.query(
    `UPDATE ortho_permission_rules SET revoked_at = NOW(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL`,
    [ruleId, session.username],
  );
  return { ok: true };
}

export async function applyOrthoPrivacyPresetDb(input: {
  subjectType: OrthoSubjectType;
  subjectKey: string;
  preset: "blind_photo_assistant" | "hide_ortho_module" | "standard_doctor" | "reset_subject";
  reason: string;
  session: SessionInfo;
}): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  await ensureOrthoPrivacySchema();
  const isOwner = await isSessionTrueOwner(input.session);
  if (!isOwner) {
    return {
      ok: false,
      status: 403,
      message: "تطبيق القوالب الشاملة وإعادة ضبط القواعد محصور بالمالك الحقيقي فقط.",
    };
  }

  if (input.subjectType === "user") {
    const targetUser = await lookupUserOwnership(input.subjectKey);
    if (targetUser.isOwner) {
      return { ok: false, status: 403, message: "لا يمكن تطبيق قوالب تقييد على حساب المالك الحقيقي." };
    }
  }

  const pool = dbMod.getPool();
  await pool.query(
    `UPDATE ortho_permission_rules SET revoked_at = NOW(), revoked_by = $3
     WHERE subject_type = $1 AND subject_key = $2 AND revoked_at IS NULL`,
    [input.subjectType, input.subjectKey, input.session.username],
  );
  if (input.preset === "reset_subject") return { ok: true };

  const insertRule = async (permissionKey: OrthoPermissionKey, effect: OrthoPermissionEffect) => {
    await createOrthoPermissionRuleDb({
      subjectType: input.subjectType,
      subjectKey: input.subjectKey,
      permissionKey,
      effect,
      scopeType: "global",
      scopeValue: null,
      expiresAt: null,
      reason: input.reason,
      createdBy: input.session.username,
      grantedByIsOwner: true,
    });
  };

  if (input.preset === "hide_ortho_module") {
    await insertRule("ortho.module.access", "deny");
    return { ok: true };
  }

  if (input.preset === "blind_photo_assistant") {
    const allowKeys: OrthoPermissionKey[] = [
      "ortho.module.access",
      "ortho.tab.sessions",
      "ortho.tab.media",
      "ortho.data.blind_create",
      "ortho.photo.capture",
      "ortho.photo.upload",
    ];
    const denyKeys: OrthoPermissionKey[] = [
      "ortho.data.read",
      "ortho.tab.overview",
      "ortho.tab.questionnaire",
      "ortho.tab.exam",
      "ortho.tab.analysis",
      "ortho.tab.ceph",
      "ortho.tab.photos",
      "ortho.tab.models3d",
      "ortho.tab.cast_analysis",
      "ortho.tab.diagnosis",
      "ortho.tab.plan",
      "ortho.tab.retention",
      "ortho.tab.reports",
      "ortho.media.view",
      "ortho.photo.download",
      "ortho.data.delete",
      "ortho.photo.edit",
      "ortho.report.print",
      "ortho.report.export",
      "ortho.ai.use",
    ];
    for (const k of allowKeys) await insertRule(k, "allow");
    for (const k of denyKeys) await insertRule(k, "deny");
    return { ok: true };
  }

  if (input.preset === "standard_doctor") {
    const allowKeys: OrthoPermissionKey[] = [
      "ortho.module.access",
      "ortho.tab.dashboard",
      "ortho.tab.overview",
      "ortho.tab.questionnaire",
      "ortho.tab.exam",
      "ortho.tab.media",
      "ortho.tab.analysis",
      "ortho.tab.ceph",
      "ortho.tab.photos",
      "ortho.tab.models3d",
      "ortho.tab.cast_analysis",
      "ortho.tab.diagnosis",
      "ortho.tab.plan",
      "ortho.tab.sessions",
      "ortho.tab.retention",
      "ortho.tab.reports",
      "ortho.data.read",
      "ortho.data.create",
      "ortho.data.edit",
      "ortho.photo.capture",
      "ortho.photo.upload",
      "ortho.photo.edit",
      "ortho.media.view",
      "ortho.measurement.perform",
      "ortho.measurement.edit",
      "ortho.measurement.approve",
      "ortho.diagnosis.approve",
      "ortho.plan.approve",
      "ortho.adjustments.record",
      "ortho.adjustments.approve",
      "ortho.report.print",
      "ortho.report.export",
      "ortho.presentation.create",
      "ortho.presentation.anonymize",
      "ortho.ai.use",
    ];
    for (const k of allowKeys) await insertRule(k, "allow");
  }
  return { ok: true };
}

export async function createOrthoDelegationDb(input: {
  delegateUserId: string;
  allowedPermissionKeys: OrthoPermissionKey[];
  allowedBranches: string[];
  allowedDoctors?: string[];
  allowedCases?: string[];
  expiresAt?: string | null;
  reason: string;
  session: SessionInfo;
}): Promise<{ ok: true; id: string } | { ok: false; status: number; message: string }> {
  await ensureOrthoPrivacySchema();
  const isOwner = await isSessionTrueOwner(input.session);
  if (!isOwner) {
    return { ok: false, status: 403, message: "إنشاء التفويضات الإدارية محصور بالمالك الحقيقي فقط ولا يملكه المدير." };
  }
  const targetUser = await lookupUserOwnership(input.delegateUserId);
  if (targetUser.isOwner) {
    return { ok: false, status: 400, message: "المالك الحقيقي يملك كامل الصلاحيات أصلًا ولا يُفوَّض." };
  }
  const pool = dbMod.getPool();
  const safeKeys = input.allowedPermissionKeys.filter((k) => !OWNER_ONLY_PERMISSIONS.has(k));
  if (safeKeys.length === 0) {
    return { ok: false, status: 400, message: "لا توجد صلاحيات قابلة للتفويض بعد استبعاد الصلاحيات الحصرية بالمالك." };
  }
  const id = `opd-${crypto.randomUUID()}`;
  await pool.query(
    `INSERT INTO ortho_permission_delegations
       (id, delegate_user_id, allowed_permission_keys_json, allowed_branches_json, allowed_doctors_json, allowed_cases_json, expires_at, reason, granted_by, created_by_is_owner)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,TRUE)`,
    [
      id,
      input.delegateUserId,
      JSON.stringify(safeKeys),
      JSON.stringify(input.allowedBranches),
      JSON.stringify(input.allowedDoctors ?? []),
      JSON.stringify(input.allowedCases ?? []),
      input.expiresAt ?? null,
      input.reason,
      input.session.username,
    ],
  );
  return { ok: true, id };
}

export async function revokeOrthoDelegationDb(
  id: string,
  session: SessionInfo,
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  await ensureOrthoPrivacySchema();
  const isOwner = await isSessionTrueOwner(session);
  if (!isOwner) {
    return { ok: false, status: 403, message: "إلغاء التفويضات الإدارية محصور بالمالك الحقيقي فقط." };
  }
  const pool = dbMod.getPool();
  const res = await pool.query(
    `UPDATE ortho_permission_delegations SET revoked_at = NOW(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL`,
    [id, session.username],
  );
  if ((res.rowCount ?? 0) === 0) {
    return { ok: false, status: 404, message: "التفويض غير موجود أو ملغى مسبقًا." };
  }
  return { ok: true };
}
