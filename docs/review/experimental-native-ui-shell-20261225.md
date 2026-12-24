# Native experimental chrome and staff/settings parity (2026-12-25)

Base: `9beb1b14b3f57e77126c7b8ebc87cde96bc05611` in **Aqlanf10/aqlan-center**, not Mini or Classic.

## What this slice changes

- Familiar right desktop sidebar, top header with clinic time and local permitted-screen search, bottom mobile navigation (four main entries and More). Order and icons mirror the original AppShell, rather than the generic CanonicalShell. The data plane remains canonical; screen search never fetches patient data. Every link and page body is projected from the exact canonical whitelist and current record scopes. No legacy shortcuts, AI, badge polling, role inference, or legacy session fallback is enabled.
- The existing governed `/visits` Today board is labelled “اليوم”. Root is still a safe navigation dashboard, not the marker-free Today workflow. No unrelated feature is falsely advertised or reintroduced.
- Restore the familiar settings cards and native `/settings/users` account list with the canonical staff editor. Links reuse the same destination projection instead of independent role checks.
- Restore the existing protected-owner settings view with real canonical status and self-clinician binding. In canonical mode there is no owner-reenrollment form or browser write to setup.
- Read-only audit and settings history routes already use the canonical audit capability. History restoration uses the server's per-key `__canWrite` and existing expected-version CAS, and redacted financial history is explicitly identified as hidden.
- Retain existing immutable audit and permission editor; canonical login suspension now rotates only the existing permission revision, atomically with the lifecycle write. No schema migration or issuer change. Exact unknown procurement and staff-access descendants remain unavailable.

## Verification

- Pure TypeScript navigation witness: 20 assertions passed (owner-only, independent record scopes, whole booking scope, capability-denied audit/history, unknown paths, menu projection).
- Individual TypeScript syntax/transpilation review; full typecheck and built-browser validation tracked separately.
- Real isolated PostgreSQL 18.6: 6/6 tests passed in canonical-staff-suspension.test.ts, including actual advisory-lock contention observed with pg_blocking_pids, positive delegated manager and owner actions, denied owner/stronger target, session non-resurrection and audit rollback.
- Full project TypeScript passed on the second/third suspension patch. Navigation Vitest: 5/5.
- Real isolated PostgreSQL 18.6 self-password tests: 5/5 (protected owner and limited assistant, independent attempts, audit rollback, two-connection race); legacy self-password unit tests 23/23. The new built-app HTTP case is pending on the integrated head.
- New Vitest navigation suite and additive synthetic built-browser role journey in existing canonical-entry fixture: desktop order, mobile bottom nav, owner-only setup, audit and history, no foreign-role access, direct HTTP 403 and no DDL. Must run on the integrated head with full CI and synthetic DB. Existing acceptance tests are retained.
- All changes confined to experimental branch; no production, Railway, database, or clinical data touched.

## Explicit blockers and deferred functionality

1. **Resolved source-level lifecycle race:** `handleUserSuspensionPost` previously admitted a canonical request, committed the authorization transaction, then invoked a separate lifecycle writer. The new writer takes the same exclusive lifecycle fence before proving actor and target, shares a READ COMMITTED transaction with lifecycle/audit writes, updates only the target revision under CAS, proves the trigger advanced the epoch, revalidates actor and transaction identity before commit. The existing session is invalid after suspension and remains invalid after lifting. A real two-connection PG18 barrier established that a queued suspend or lift after grant revocation refuses without changing the target or its audit; audit failure rolls back the complete operation. The canonical control is enabled only with the corresponding capabilities; target-level delegation remains server-enforced. The test is synthetic, not evidence of exploitation on live data.
2. New canonical staff creation still returns 409 `ready_account_create_requires_b2`; legacy commission/profile fields cannot be edited via generic canonical staff account endpoint. No simulated or role-based form is exposed.
3. Implemented canonical self-password writer under the exclusive lifecycle fence, signed subject only, independent persisted limits, current password verification, CAS hash/epoch, atomic audit, no hash exposure, and fresh login required. The backend is proved on isolated PG18, but the canonical account navigation remains unregistered pending integrated built-app HTTP and browser validation. Do not expose a generic self-reset or target selection.
4. Reports, finance, HR, messages, clinical and media journeys are separate agent workstreams. No new route from them is shown until its full UI→HTTP→domain path is proved and registered.
5. Canonical settings readiness/backup/export/reset and other specialized pages remain held if their complete UI is not established. Never infer operational readiness from the map count.
