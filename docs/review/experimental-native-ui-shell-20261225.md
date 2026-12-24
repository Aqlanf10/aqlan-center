# Native experimental chrome and staff/settings parity (2026-12-25)

Base: `9beb1b14b3f57e77126c7b8ebc87cde96bc05611` in **Aqlanf10/aqlan-center**, not Mini or Classic.

## What this slice changes

- Familiar right desktop sidebar, top header with clinic time and local permitted-screen search, bottom mobile navigation (four main entries and More). Order and icons mirror the original AppShell, rather than the generic CanonicalShell. The data plane remains canonical; screen search never fetches patient data. Every link and page body is projected from the exact canonical whitelist and current record scopes. No legacy shortcuts, AI, badge polling, role inference, or legacy session fallback is enabled.
- The existing governed `/visits` Today board is labelled “اليوم”. Root is still a safe navigation dashboard, not the marker-free Today workflow. No unrelated feature is falsely advertised or reintroduced.
- Restore the familiar settings cards and native `/settings/users` account list with the canonical staff editor. Links reuse the same destination projection instead of independent role checks.
- Restore the existing protected-owner settings view with real canonical status and self-clinician binding. In canonical mode there is no owner-reenrollment form or browser write to setup.
- Read-only audit and settings history routes already use the canonical audit capability. History restoration uses the server's per-key `__canWrite` and existing expected-version CAS, and redacted financial history is explicitly identified as hidden.
- Retain existing immutable audit and permission editor; no changes to SQL, schema, session issuer, runtime authorization or grant documents. Exact unknown procurement and staff-access descendants remain unavailable.

## Verification

- Pure TypeScript navigation witness: 20 assertions passed (owner-only, independent record scopes, whole booking scope, capability-denied audit/history, unknown paths, menu projection).
- Individual TypeScript syntax/transpilation review only; no full project build or browser tests executed in this environment.
- New Vitest navigation suite and additive synthetic built-browser role journey in existing canonical-entry fixture: desktop order, mobile bottom nav, owner-only setup, audit and history, no foreign-role access, direct HTTP 403 and no DDL. Must run on the integrated head with full CI and synthetic DB. Existing acceptance tests are retained.
- All changes confined to experimental branch; no production, Railway, database, or clinical data touched.

## Explicit blockers and deferred functionality

1. **Security blocker:** `lib/hr-stage3-route-handlers.ts:665–748` `handleUserSuspensionPost` admits `staff.permissions.edit`/ `staff.accounts.disable` in `withStaffOperation` (line 675), then exits that transaction before invoking `liftUserLoginSuspension` (line 740) or `suspendUserLoginAccess` (line 748). A deterministic two-connection barrier must revoke while the actor is paused after admission and before the write. Expected outcome on the eventual fix: refusal, no suspension or audit mutation, owner and legacy protections intact. Canonical suspension button stays held pending same-transaction proof; marker-free UI unchanged. This is source-level TOCTOU evidence, not an observed production privilege escalation.
2. New canonical staff creation still returns 409 `ready_account_create_requires_b2`; legacy commission/profile fields cannot be edited via generic canonical staff account endpoint. No simulated or role-based form is exposed.
3. Password self-service API still uses legacy `requireSession`; the old account button is not used under canonical identity until a reviewed canonical own-account journey is available.
4. Reports, finance, HR, messages, clinical and media journeys are separate agent workstreams. No new route from them is shown until its full UI→HTTP→domain path is proved and registered.
5. Canonical settings readiness/backup/export/reset and other specialized pages remain held if their complete UI is not established. Never infer operational readiness from the map count.
