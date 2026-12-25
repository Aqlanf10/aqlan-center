import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { NO_STORE } from "./canonical-patient-http";
import { runCanonicalReadSnapshot } from "./canonical-read-snapshot";
import { ensureSchema, getPool, insertAuditRow, usesSharedLocalDatabaseConnection, type DbClient, type DbPool } from "./db";
import { IdentityPreviewError } from "./hr-identity-preview";
import { readHrIdentitySources } from "./hr-identity-sources";
import { applyHrPersonIdentityPlan, reviewHrPersonIdentity, type PersonIdentityReceipt } from "./hr-person-identity";
import {
  buildPersonIdentityPlan,
  identityDigest,
  parsePersonIdentityPlan,
  type PersonIdentityDecision,
} from "./hr-person-identity-plan";
import { readPersonIdentitySchema } from "./hr-person-identity-schema-state";
import {
  commitHrUnifiedOnboarding,
  HrOnboardingError,
  loadHrOnboardingCatalogOn,
  previewHrUnifiedOnboarding,
  type HrOnboardingActor,
} from "./hr-unified-onboarding";
import { bodyErrorResponse, readJsonBody } from "./http-body";
import { JSON_BODY_LIMIT_BYTES } from "./security-limits";
import { requireSession } from "./session";
import { authorizeUserAccountMutation, resolveLiveStaffAccess } from "./staff-access-server";
import { revalidateVerifiedDurableSession, type VerifiedDurableSession } from "./staff-durable-session";
import {
  liftUserLoginSuspension,
  loadOpenStaffServiceTerminationsWith,
  reactivateStaffService,
  StaffLifecycleError,
  suspendUserLoginAccess,
  terminateStaffService,
} from "./staff-lifecycle";
import {
  assertStaffOperation,
  staffOperationCapabilities,
  staffOperationIdentity,
  staffOperationIsProtectedOwner,
  withStaffOperation,
} from "./staff-operation-runtime";
import { staffAdmissionRefusal } from "./staff-capability-editor";
import { currentStaffEntryMode } from "./staff-entry-mode";
import { selectRequestStaffEnvelope } from "./staff-session-admission";
import { withIsolation } from "./transactions";
import { staffLifecycleLockKey } from "./legacy-staff-schema.mjs";
import { loadAdministrativeTargetState, loadExclusiveWriterAuthority, type AdministrativeTargetState } from "./staff-authority-proof-internal";
import { hasStaffCapability, validateStaffAccountChange } from "./staff-capabilities";
import { changeCanonicalUserLoginSuspension } from "./canonical-staff-suspension";
import { changeCanonicalStaffServiceLifecycle } from "./canonical-staff-service-lifecycle";

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE });
}

function unauthenticated(): NextResponse {
  return json({ message: "انتهت الجلسة. سجّل الدخول من جديد." }, 401);
}

function forbidden(message = "ليس لديك صلاحية تنفيذ هذا الإجراء."): NextResponse {
  return json({ code: "forbidden", message }, 403);
}

function parseId(raw: string): number | null {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

async function resolveCanonicalHrActor(
  handle: VerifiedDurableSession,
  action: "hr.staff.manage" | "staff.permissions.edit",
): Promise<HrOnboardingActor> {
  return withStaffOperation(getPool(), handle, action, async (client, op) => {
    const identity = await staffOperationIdentity(client, op, action);
    const caps = await staffOperationCapabilities(
      client,
      op,
      action,
      ["staff.accounts.create", "staff.accounts.disable"],
    );
    const isOwner = await staffOperationIsProtectedOwner(client, op, action);
    await assertStaffOperation(client, op, action);
    return {
      userId: identity.userId,
      username: identity.username,
      role: identity.role,
      canCreateAccounts: isOwner || caps.has("staff.accounts.create"),
      canCreateAdminAccounts: isOwner,
    };
  });
}

// ─── /api/hr/onboarding ──────────────────────────────────────────────────────

export async function handleHrOnboardingGet(): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return unauthenticated();

  if (selected.kind === "canonical") {
    try {
      const catalog = await runCanonicalReadSnapshot(
        selected.handle,
        "hr.staff.manage",
        (q, scope) =>
          loadHrOnboardingCatalogOn(q, {
            b2CanonicalAuthorized: true,
            actor: {
              canCreateAccounts: scope.isProtectedOwner() || scope.granted("staff.accounts.create"),
              canCreateAdminAccounts: scope.isProtectedOwner(),
            },
          }),
        { errorPrefix: "HR_ONBOARDING_CATALOG", maxBytes: 2 * 1024 * 1024 },
      );
      return json(catalog);
    } catch (error) {
      const refusal = staffAdmissionRefusal(error);
      if (refusal) return json({ code: refusal.code, message: refusal.message }, refusal.status);
      return json({ message: "تعذّر تحميل دليل التسجيل الموحّد." }, 500);
    }
  }

  if ((await currentStaffEntryMode()) === "canonical") {
    return json(
      {
        code: "ready_account_create_requires_b2",
        message: "هذا المسار يتطلب جلسة الهوية الموحّدة المختومة (B2).",
      },
      403,
    );
  }

  const session = await requireSession();
  if (!session) return unauthenticated();
  const access = await resolveLiveStaffAccess(session);
  if (!access || (!access.isOwner && session.role !== "admin" && !access.effective["hr.staff.manage"])) {
    return forbidden("إضافة وربط الموظفين والأطباء للمدير المخوّل وحده.");
  }

  try {
    await ensureSchema();
    const catalog = await loadHrOnboardingCatalogOn(getPool(), {
      b2CanonicalAuthorized: false,
      actor: {
        canCreateAccounts: access.isOwner || access.effective["staff.accounts.create"] !== false,
        canCreateAdminAccounts: access.isOwner,
      },
    });
    return json(catalog);
  } catch {
    return json({ message: "تعذّر تحميل دليل التسجيل الموحّد." }, 500);
  }
}

export async function handleHrOnboardingPost(request: Request): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return unauthenticated();

  let body: Record<string, unknown>;
  try {
    const raw = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return json({ message: "الطلب غير صالح." }, 400);
    }
    body = raw as Record<string, unknown>;
  } catch (error) {
    return bodyErrorResponse(error) ?? json({ message: "الطلب غير صالح." }, 400);
  }

  let actor: HrOnboardingActor;
  if (selected.kind === "canonical") {
    try {
      actor = await resolveCanonicalHrActor(selected.handle, "hr.staff.manage");
    } catch (error) {
      const refusal = staffAdmissionRefusal(error);
      if (refusal) return json({ code: refusal.code, message: refusal.message }, refusal.status);
      return forbidden("إضافة وربط الموظفين والأطباء للمدير المخوّل وحده.");
    }
  } else {
    if ((await currentStaffEntryMode()) === "canonical") {
      return json(
        {
          code: "ready_account_create_requires_b2",
          message: "إنشاء الحسابات في وضع الهوية المختومة محجوز لمسار B2 بجلسة موحّدة مصرح بها.",
        },
        409,
      );
    }
    const session = await requireSession();
    if (!session) return unauthenticated();
    const access = await resolveLiveStaffAccess(session);
    if (!access || (!access.isOwner && session.role !== "admin" && !access.effective["hr.staff.manage"])) {
      return forbidden("إضافة وربط الموظفين والأطباء للمدير المخوّل وحده.");
    }
    await ensureSchema();
    actor = {
      userId: session.userId,
      username: session.username,
      role: session.role,
      canCreateAccounts: access.isOwner || access.effective["staff.accounts.create"] !== false,
      canCreateAdminAccounts: access.isOwner,
    };
  }

  const mode = body.mode === "commit" ? "commit" : "preview";
  const canonicalSession = selected.kind === "canonical" ? selected.handle : undefined;
  try {
    if (mode === "preview") {
      const preview = await previewHrUnifiedOnboarding(getPool(), body, actor, {
        canonicalSession,
      });
      return json(preview);
    }
    const result = await commitHrUnifiedOnboarding(getPool(), body, actor, {
      idempotencyKey: body.idempotencyKey,
      confirmedPlan: body.confirmedPlan,
      canonicalSession,
    });
    return json(result, result.replayed ? 200 : 201);
  } catch (error) {
    if (error instanceof HrOnboardingError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    const refusal = staffAdmissionRefusal(error);
    if (refusal) {
      return json({ code: refusal.code, message: refusal.message }, refusal.status);
    }
    return json({ message: "تعذّر إتمام عملية التسجيل والربط الموحّد." }, 500);
  }
}

// ─── /api/hr/identity-reconcile ──────────────────────────────────────────────

async function identityTransactionId(client:DbClient):Promise<string> {
  await client.query("SAVEPOINT staff_hr_identity_transaction_check");
  await client.query("RELEASE SAVEPOINT staff_hr_identity_transaction_check");
  const {rows}=await client.query<{xid:string;isolation:string}>("SELECT pg_current_xact_id()::text AS xid,current_setting('transaction_isolation') AS isolation");
  if(rows.length!==1||rows[0].isolation!=="read committed")throw new Error("STAFF_OPERATION_TRANSACTION_REQUIRED");
  return rows[0].xid;
}

export async function applyCanonicalPersonIdentityPlanIn(
  pool: DbPool,
  handle: VerifiedDurableSession,
  input: { requestId: string; plan: unknown },
): Promise<PersonIdentityReceipt> {
  if (
    !input
    || typeof input.requestId !== "string"
    || !/^[A-Za-z0-9_-]{8,100}$/.test(input.requestId)
  ) {
    throw new IdentityPreviewError(400, "مفتاح طلب الهوية غير صالح.");
  }
  const supplied = parsePersonIdentityPlan(input.plan);
  const operation = supplied.decisions.some(
    (d) => d.closeAccountLinkIds.length > 0 || d.closePartyLinkId !== null,
  )
    ? "correct"
    : "apply";
  const intentDigest = identityDigest({ operation, plan: supplied });

  if (process.env.USE_LOCAL_DB === "true" || usesSharedLocalDatabaseConnection()) {
    throw new Error("STAFF_OPERATION_EXCLUSIVE_CONNECTION_REQUIRED");
  }
  return withIsolation(pool, "READ COMMITTED", async (client) => {
    const xid = await identityTransactionId(client);
    await client.query("SET LOCAL lock_timeout = '5s'");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [staffLifecycleLockKey("public")]);
    // Same lock order as canonical B2 onboarding: lifecycle, HR identity domain, rows.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('hr-person-identity-v1',0))");
    const proof = await loadExclusiveWriterAuthority(client, handle, "hr.staff.manage", "public");
    if (!hasStaffCapability(proof.access, "staff.profile.edit")) throw new Error("STAFF_OPERATION_CAPABILITY_DENIED");
    const actor = { userId: proof.user.id, username: proof.user.username, role: proof.user.role };
    if (!(await readPersonIdentitySchema(client))) {
      throw new IdentityPreviewError(503, "نموذج الهوية غير مسجل؛ التطبيق غير متاح.");
    }
    await client.query("LOCK TABLE users,parties,hr_staff,hr_contracts,hr_payroll_items,payables IN SHARE MODE");

    const prior = (
      await client.query<{ intent_digest: string; response: PersonIdentityReceipt }>(
        `SELECT intent_digest, response FROM hr_identity_import_runs
          WHERE actor_user_id = $1 AND operation = $2 AND request_id = $3`,
        [actor.userId, operation, input.requestId],
      )
    ).rows[0];
    if (prior) {
      if (prior.intent_digest !== intentDigest) {
        throw new IdentityPreviewError(409, "استُخدم مفتاح الطلب لمحتوى مختلف.");
      }
      if (await identityTransactionId(client)!==xid || !revalidateVerifiedDurableSession(handle)) throw new Error("STAFF_OPERATION_SESSION_EXPIRED");
      return prior.response;
    }
    if (
      (await client.query("SELECT id FROM hr_identity_import_runs WHERE plan_digest = $1", [supplied.planDigest]))
        .rows.length > 0
    ) {
      throw new IdentityPreviewError(409, "طُبقت هذه الخطة سابقًا؛ استخدم إيصال الطلب الأصلي.");
    }

    const sources = await readHrIdentitySources(client);
    const plan = buildPersonIdentityPlan(sources, supplied.decisions);
    if (plan.planDigest !== supplied.planDigest) {
      throw new IdentityPreviewError(409, "تغيّرت المصادر أو المخطط بعد المعاينة؛ أعد المعاينة والمراجعة.");
    }
    if (plan.steps.some((s) => s.action === "conflict")) {
      throw new IdentityPreviewError(409, "الخطة تتضمن تعارضات؛ لم يُطبّق أي قرار.");
    }

    // No account or clinician link affecting the owner, the actor itself, or a
    // target outside the delegate's authority. An effective/future termination
    // cannot be bypassed by moving an account to another HR profile.
    const affected = new Set<number>();
    const staffIds = new Set<number>();
    const ownerParty = sources.accounts.find(account => account.id === proof.ownerUserId)?.partyId;
    for (const [index, decision] of plan.decisions.entries()) {
      const step = plan.steps[index]!;
      if (step.action === "skip") continue;
      if (decision.staffId !== null) {
        staffIds.add(decision.staffId);
        const priorStaff = sources.staff.find(staff => staff.id === decision.staffId);
        if (priorStaff?.userId !== null && priorStaff?.userId !== undefined) affected.add(priorStaff.userId);
        for (const link of sources.accountLinks ?? []) if (!link.closed && link.staffId === decision.staffId) affected.add(link.userId);
        if ((sources.partyLinks ?? []).some(link => !link.closed && link.staffId === decision.staffId && link.partyId === ownerParty)) {
          throw new IdentityPreviewError(403, "رابط جهة المالك المحمي لا يعدّل من هذا المسار.");
        }
      }
      for (const userId of step.userIds) affected.add(userId);
      if (decision.partyId !== null || decision.closePartyLinkId !== null) {
        if (!hasStaffCapability(proof.access, "hr.payroll.manage")) throw new Error("STAFF_OPERATION_CAPABILITY_DENIED");
        if (ownerParty !== null && ownerParty !== undefined && decision.partyId === ownerParty) throw new IdentityPreviewError(403, "جهة المالك المحمي لا تعدّل من هذا المسار.");
      }
    }
    const userIds = [...affected].sort((a,b)=>a-b);
    if (userIds.includes(proof.ownerUserId) || userIds.includes(actor.userId)) throw new IdentityPreviewError(403, "حساب المالك أو حسابك الشخصي محمي من تعديل روابط الهوية هنا.");
    if (staffIds.size > 0 || userIds.length > 0) {
      const open = await client.query(
        `SELECT 1 FROM hr_service_terminations t JOIN hr_staff h ON h.id=t.staff_id
          WHERE t.reactivated_at IS NULL AND (t.staff_id=ANY($1::int[]) OR h.user_id=ANY($2::int[])
            OR EXISTS(SELECT 1 FROM hr_staff_account_links l WHERE l.staff_id=t.staff_id AND l.closed_at IS NULL AND l.user_id=ANY($2::int[]))) LIMIT 1`,
          [[...staffIds], userIds],
      );
      if (open.rows.length) throw new IdentityPreviewError(409, "أغلق قرار إنهاء الخدمة من مساره المصرح أولًا؛ لا تعاد روابط حساب مرتبط بإنهاء خدمة مفتوح.");
    }
    const targets: AdministrativeTargetState[] = [];
    for (const userId of userIds) {
      const target = await loadAdministrativeTargetState(client,userId,"public","update");
      const policy = validateStaffAccountChange(proof.access,{userId,ownerUserId:target.ownerUserId,isOwner:target.isOwner,document:target.document},["profile.edit"]);
      if (!policy.ok) throw new IdentityPreviewError(403,"الحساب المطلوب خارج نطاق تفويضك.");
      targets.push(target);
    }

    const runId = randomUUID();
    const people: PersonIdentityReceipt["people"] = [];
    for (const [index, decision] of plan.decisions.entries()) {
      const step = plan.steps[index]!;
      if (step.action === "skip") {
        people.push({
          key: step.key,
          staffId: step.staffId!,
          revision: step.revision,
          action: "skip",
          eventIds: [],
        });
        continue;
      }
      let staffId = step.staffId;
      const revision = step.revision + 1;
      const eventIds: string[] = [];
      if (staffId === null) {
        const { rows: [created] } = await client.query<{ id: number }>(
          `INSERT INTO hr_staff(full_name, work_status, contract_kind, identity_revision, created_by)
           VALUES ($1, 'unconfirmed', 'unspecified', 1, $2) RETURNING id`,
          [decision.fullName, actor.username],
        );
        staffId = created.id;
      } else {
        const updated = await client.query(
          "UPDATE hr_staff SET identity_revision = $2, updated_at = clock_timestamp() WHERE id = $1 AND identity_revision = $3",
          [staffId, revision, step.revision],
        );
        if (updated.rowCount !== 1) {
          throw new IdentityPreviewError(409, "تغيّرت مراجعة هوية الشخص.");
        }
      }

      const recordEv = async (evAction: string, details: Record<string, unknown>, dec: PersonIdentityDecision) => {
        const { rows: [ev] } = await client.query<{ id: string }>(
          `INSERT INTO hr_identity_events(run_id, staff_id, revision, actor_user_id, action, reason, source_ref, details)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb) RETURNING id::text AS id`,
          [runId, staffId, revision, actor.userId, evAction, dec.reason, dec.sourceRef, JSON.stringify(details)],
        );
        eventIds.push(ev.id);
        return ev.id;
      };

      await recordEv(step.action === "create" ? "create" : "confirm", { previousRevision: step.revision }, decision);
      for (const linkId of decision.closeAccountLinkIds) {
        const evId = await recordEv("close_account", { linkId }, decision);
        const updated = await client.query(
          `UPDATE hr_staff_account_links SET closed_at = clock_timestamp(), closed_event_id = $3
            WHERE id = $1 AND staff_id = $2 AND closed_at IS NULL`,
          [linkId, staffId, evId],
        );
        if (updated.rowCount !== 1) throw new IdentityPreviewError(409, "تغيّر رابط الحساب.");
      }
      if (decision.closePartyLinkId !== null) {
        const evId = await recordEv("close_party", { linkId: decision.closePartyLinkId }, decision);
        const updated = await client.query(
          `UPDATE hr_staff_party_links SET closed_at = clock_timestamp(), closed_event_id = $3
            WHERE id = $1 AND staff_id = $2 AND closed_at IS NULL`,
          [decision.closePartyLinkId, staffId, evId],
        );
        if (updated.rowCount !== 1) throw new IdentityPreviewError(409, "تغيّر رابط الجهة.");
      }
      for (const uId of step.userIds) {
        if ((sources.accountLinks ?? []).some((l) => l.staffId === staffId && l.userId === uId && !l.closed)) continue;
        const evId = await recordEv("link_account", { userId: uId }, decision);
        await client.query(
          "INSERT INTO hr_staff_account_links(staff_id, user_id, opened_event_id) VALUES ($1, $2, $3)",
          [staffId, uId, evId],
        );
      }
      if (
        step.partyId !== null
        && !(sources.partyLinks ?? []).some((l) => l.staffId === staffId && l.partyId === step.partyId && !l.closed)
      ) {
        const evId = await recordEv("link_party", { partyId: step.partyId }, decision);
        await client.query(
          "INSERT INTO hr_staff_party_links(staff_id, party_id, opened_event_id) VALUES ($1, $2, $3)",
          [staffId, step.partyId, evId],
        );
      }

      await insertAuditRow(client, {
        action: "hr.identity.reconcile",
        entity: "hr_identity",
        entityId: String(staffId),
        entityLabel: `هوية الشخص ${staffId}`,
        actor: actor.username,
        actorRole: actor.role,
        details: {
          runId,
          revision,
          eventIds,
          planDigest: plan.planDigest,
          reason: decision.reason,
          sourceRef: decision.sourceRef,
        },
      });
      people.push({ key: step.key, staffId, revision, action: step.action, eventIds });
    }

    const receipt: PersonIdentityReceipt = {
      runId,
      requestId: input.requestId,
      planDigest: plan.planDigest,
      actorUserId: actor.userId,
      people,
    };
    await client.query(
      `INSERT INTO hr_identity_import_runs(id, actor_user_id, operation, request_id, plan_digest, intent_digest, response)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
      [runId, actor.userId, operation, input.requestId, plan.planDigest, intentDigest, JSON.stringify(receipt)],
    );
    // Rotate only the revision of each affected account, preserving grants and
    // provider identity. The frozen trigger advances its epoch; old tokens do
    // not acquire a new HR task/leave identity when a link changes.
    for (const target of targets) {
      const next=target.document.revision+1;
      if (!Number.isSafeInteger(next)||next>2147483647) throw new IdentityPreviewError(409,"تعذّر تحديث مراجعة حساب مرتبط.");
      const rows=await client.query<{epoch:string}>(`UPDATE users SET permissions=$2
         WHERE id=$1 AND authorization_mode='canonical' AND authorization_epoch::text=$3
         AND (permissions::jsonb->>'revision')::bigint=$4 RETURNING authorization_epoch::text AS epoch`,
         [target.user.id,JSON.stringify({...target.document,revision:next}),target.user.authorizationEpoch,target.document.revision]);
      if (rows.rows.length!==1||BigInt(rows.rows[0].epoch)!==BigInt(target.user.authorizationEpoch)+1n) throw new IdentityPreviewError(409,"تغيّرت مراجعة حساب مرتبط.");
      await insertAuditRow(client,{action:"staff.account.update",entity:"user",entityId:target.user.id,
        actor:actor.username,actorRole:actor.role,entityLabel:target.user.username,
        details:{hrIdentityReconcile:runId,grantValuesUnchanged:true,sessionsRevoked:true}});
      if ((await loadAdministrativeTargetState(client,target.user.id,"public","update")).document.revision!==next) throw new IdentityPreviewError(409,"تعذّر إثبات مراجعة الحساب.");
    }
    await loadExclusiveWriterAuthority(client,handle,"hr.staff.manage","public");
    if (await identityTransactionId(client)!==xid || !revalidateVerifiedDurableSession(handle)) throw new Error("STAFF_OPERATION_SESSION_EXPIRED");
    return receipt;
  });
}

export async function handleHrIdentityReconcilePost(request: Request): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return unauthenticated();

  let body: Record<string, unknown>;
  try {
    const raw = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return json({ message: "الطلب غير صالح." }, 400);
    }
    body = raw as Record<string, unknown>;
  } catch (error) {
    return bodyErrorResponse(error) ?? json({ message: "الطلب غير صالح." }, 400);
  }

  const mode = body.mode === "apply" ? "apply" : "plan";

  try {
    if (selected.kind === "canonical") {
      if (mode === "plan") {
        const plan = await runCanonicalReadSnapshot(
          selected.handle,
          "hr.staff.manage",
          async (q) => buildPersonIdentityPlan(await readHrIdentitySources(q), body.decisions),
          { errorPrefix: "HR_IDENTITY_RECONCILE_PLAN", maxBytes: 2 * 1024 * 1024 },
        );
        if (
          typeof body.expectedSourceDigest === "string"
          && body.expectedSourceDigest !== plan.sourceFingerprint
        ) {
          return json(
            {
              code: "stale_preview",
              message: "تغيّرت البيانات بعد المعاينة؛ حدّث المعاينة قبل بناء خطة التسوية.",
            },
            409,
          );
        }
        if (plan.steps.some((s) => s.action === "conflict")) {
          return json(
            {
              code: "identity_conflict",
              message: "تتضمن القرارات المختارة تعارض ربط فعليًا؛ لم تُعتمد الخطة.",
              plan,
            },
            409,
          );
        }
        return json({ ok: true, plan });
      }

      if (body.confirmedPlan !== true) {
        return json({ code: "confirmation_required", message: "يلزم تأكيد الموافقة الصريحة على خطة التسوية." }, 400);
      }
      const receipt = await applyCanonicalPersonIdentityPlanIn(getPool(), selected.handle, {
        requestId: typeof body.requestId === "string" ? body.requestId : "",
        plan: body.plan,
      });
      return json({ ok: true, receipt });
    }

    // Studio path
    const session = await requireSession();
    if (!session) return unauthenticated();
    const access = await resolveLiveStaffAccess(session);
    if (
      !access
      || (!access.isOwner
        && (session.role !== "admin"
          || access.effective["hr.staff.manage"] === false
          || access.effective["staff.profile.edit"] === false))
    ) {
      return forbidden("اعتماد تسوية ربط الهويات للمدير المخوّل وحده.");
    }
    await ensureSchema();

    if (mode === "plan") {
      const plan = await reviewHrPersonIdentity(getPool(), session, body.decisions);
      if (
        typeof body.expectedSourceDigest === "string"
        && body.expectedSourceDigest !== plan.sourceFingerprint
      ) {
        return json(
          {
            code: "stale_preview",
            message: "تغيّرت البيانات بعد المعاينة؛ حدّث المعاينة قبل بناء خطة التسوية.",
          },
          409,
        );
      }
      if (plan.steps.some((s) => s.action === "conflict")) {
        return json(
          {
            code: "identity_conflict",
            message: "تتضمن القرارات المختارة تعارض ربط فعليًا؛ لم تُعتمد الخطة.",
            plan,
          },
          409,
        );
      }
      return json({ ok: true, plan });
    }

    if (body.confirmedPlan !== true) {
      return json({ code: "confirmation_required", message: "يلزم تأكيد الموافقة الصريحة على خطة التسوية." }, 400);
    }

    const receipt = await applyHrPersonIdentityPlan(getPool(), session, {
      requestId: typeof body.requestId === "string" ? body.requestId : "",
      plan: body.plan as never,
    });
    await insertAuditRow(getPool(), {
      action: "hr.identity.reconcile",
      entity: "hr_identity",
      entityId: receipt.runId,
      entityLabel: receipt.requestId,
      actor: session.username,
      actorRole: session.role,
      details: {
        runId: receipt.runId,
        requestId: receipt.requestId,
        planDigest: receipt.planDigest,
        peopleCount: receipt.people.length,
      },
    });
    return json({ ok: true, receipt });
  } catch (error) {
    const refusal = staffAdmissionRefusal(error);
    if (refusal) return json({ code: refusal.code, message: refusal.message }, refusal.status);
    if (error instanceof IdentityPreviewError) {
      const code =
        error.status === 409
          ? "reconcile_conflict_or_stale"
          : error.status === 403
            ? "forbidden"
            : error.status === 400
              ? "invalid_reconcile_request"
              : "reconcile_unavailable";
      return json({ code, message: error.message }, error.status);
    }
    return json({ message: "تعذّر إتمام عملية تسوية الهوية." }, 500);
  }
}

// ─── /api/hr/staff/[id]/lifecycle ────────────────────────────────────────────

export async function handleHrStaffLifecycleGet(rawId: string): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return unauthenticated();

  if (selected.kind === "canonical") {
    const staffId = parseId(rawId);
    if (!staffId) return json({ message: "معرّف الموظف غير صالح." }, 400);
    try {
      const termination = await runCanonicalReadSnapshot(
        selected.handle,
        "hr.staff.manage",
        async (q) => (await loadOpenStaffServiceTerminationsWith(q)).get(staffId) ?? null,
        { errorPrefix: "HR_STAFF_LIFECYCLE_READ", maxBytes: 256 * 1024 },
      );
      return json({ staffId, termination });
    } catch (error) {
      const refusal = staffAdmissionRefusal(error);
      if (refusal) return json({ code: refusal.code, message: refusal.message }, refusal.status);
      return json({ message: "تعذّر قراءة حالة خدمة الموظف." }, 500);
    }
  }

  const session = await requireSession();
  if (!session) return unauthenticated();
  const access = await resolveLiveStaffAccess(session);
  if (!access || (!access.isOwner && session.role !== "admin" && !access.effective["hr.staff.manage"])) {
    return forbidden("قراءة حالة إنهاء الخدمة للمدير المخوّل وحده.");
  }

  const staffId = parseId(rawId);
  if (!staffId) return json({ message: "معرّف الموظف غير صالح." }, 400);

  await ensureSchema();
  const map = await loadOpenStaffServiceTerminationsWith(getPool());
  return json({ staffId, termination: map.get(staffId) ?? null });
}

export async function handleHrStaffLifecyclePost(
  request: Request,
  rawId: string,
): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return unauthenticated();

  let actor: { userId: number; username: string; role: string } | null = null;
  if (selected.kind !== "canonical") {
    if ((await currentStaffEntryMode()) === "canonical") return unauthenticated();
    const session = await requireSession();
    if (!session) return unauthenticated();
    const access = await resolveLiveStaffAccess(session);
    if (
      !access
      || (!access.isOwner
        && (session.role !== "admin"
          || access.effective["hr.staff.manage"] === false
          || access.effective["staff.accounts.disable"] === false))
    ) {
      return forbidden("إنهاء الخدمة وإعادة التفعيل للمدير المخوّل وحده.");
    }
    await ensureSchema();
    actor = { userId: session.userId, username: session.username, role: session.role };
  }

  const staffId = parseId(rawId);
  if (!staffId) return json({ message: "معرّف الموظف غير صالح." }, 400);

  let body: Record<string, unknown>;
  try {
    const raw = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return json({ message: "الطلب غير صالح." }, 400);
    }
    body = raw as Record<string, unknown>;
  } catch (error) {
    return bodyErrorResponse(error) ?? json({ message: "الطلب غير صالح." }, 400);
  }

  try {
    if (selected.kind === "canonical") {
      const action=body.action===undefined?"terminate":body.action;
      if(action!=="terminate"&&action!=="reactivate") return json({message:"الإجراء غير مدعوم."},400);
      return json(await changeCanonicalStaffServiceLifecycle(selected.handle,{staffId,action,reason:body.reason,effectiveAt:body.effectiveAt,effectiveDate:body.effectiveDate,immediate:body.immediate===true}));
    }
    if (!actor) return unauthenticated();
    if (body.action === "reactivate") {
      const res = await reactivateStaffService(getPool(), {
        staffId,
        reason: body.reason,
        actor,
      });
      return json({ ok: true, ...res });
    }
    if (body.action === "terminate" || body.action === undefined) {
      const termination = await terminateStaffService(getPool(), {
        staffId,
        reason: body.reason,
        effectiveAt: body.effectiveAt,
        effectiveDate: body.effectiveDate,
        immediate: body.immediate === true,
        actor,
      });
      return json({ ok: true, termination });
    }
    return json({ message: "الإجراء غير مدعوم." }, 400);
  } catch (error) {
    if (error instanceof StaffLifecycleError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    const refusal=staffAdmissionRefusal(error);
    if(refusal)return json({code:refusal.code,message:refusal.message},refusal.status);
    return json({ message: "تعذّر تحديث حالة خدمة الموظف." }, 500);
  }
}

// ─── /api/users/[id]/suspension ──────────────────────────────────────────────

export async function handleUserSuspensionPost(
  request: Request,
  rawId: string,
): Promise<NextResponse> {
  const selected = await selectRequestStaffEnvelope();
  if (selected.kind === "denied") return unauthenticated();

  let actor: { userId: number; username: string; role: string } | null = null;
  if (selected.kind !== "canonical") {
    // A legacy envelope is never accepted on a marked canonical database.
    if ((await currentStaffEntryMode()) === "canonical") return unauthenticated();
    const session = await requireSession();
    if (!session) return unauthenticated();
    if (session.role !== "admin") {
      return forbidden("تعليق الدخول الأمني للمدير المخوّل وحده.");
    }
    const targetIdEarly = parseId(rawId);
    if (!targetIdEarly) return json({ message: "رقم المستخدم غير صالح." }, 400);
    const authDecision = await authorizeUserAccountMutation({
      actorSession: session,
      targetUserId: targetIdEarly,
      isDeactivating: true,
    });
    if (!authDecision.ok) {
      return json({ code: "forbidden", message: authDecision.message }, authDecision.status);
    }
    await ensureSchema();
    actor = { userId: session.userId, username: session.username, role: session.role };
  }

  const targetUserId = parseId(rawId);
  if (!targetUserId) return json({ message: "رقم المستخدم غير صالح." }, 400);

  let body: Record<string, unknown>;
  try {
    const raw = await readJsonBody(request, JSON_BODY_LIMIT_BYTES);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return json({ message: "الطلب غير صالح." }, 400);
    }
    body = raw as Record<string, unknown>;
  } catch (error) {
    return bodyErrorResponse(error) ?? json({ message: "الطلب غير صالح." }, 400);
  }

  try {
    if (selected.kind === "canonical") {
      const action = body.action === undefined ? "suspend" : body.action;
      if (action !== "suspend" && action !== "unsuspend") return json({ message: "الإجراء غير مدعوم." }, 400);
      return json(await changeCanonicalUserLoginSuspension(selected.handle, { targetUserId, action, reason: body.reason }));
    }
    if (!actor) return unauthenticated();
    if (body.action === "unsuspend") {
      const lifted = await liftUserLoginSuspension(getPool(), {
        targetUserId,
        reason: body.reason,
        actor,
      });
      return json({ ok: true, ...lifted });
    }
    if (body.action === "suspend" || body.action === undefined) {
      const suspension = await suspendUserLoginAccess(getPool(), {
        targetUserId,
        reason: body.reason,
        actor,
      });
      return json({ ok: true, suspension });
    }
    return json({ message: "الإجراء غير مدعوم." }, 400);
  } catch (error) {
    if (error instanceof StaffLifecycleError) {
      return json({ code: error.code, message: error.message }, error.status);
    }
    const refusal = staffAdmissionRefusal(error);
    if (refusal) return json({ code: refusal.code, message: refusal.message }, refusal.status);
    return json({ message: "تعذّر تحديث حالة تعليق الدخول الأمني." }, 500);
  }
}
