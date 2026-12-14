# Classic patient, finance and commission review

The local integration starts at `642e22e6156368af119b1346cb2a940e090f6284` on
`feat/experimental-classic-governed-ui`. The requested source reference is
`9beb1b14b3f57e77126c7b8ebc87cde96bc05611`.

## Directory and patient file

Both revisions kept the same directory. Its canonical submit button promised to
open the file but redirected only legacy sessions. The governed profile now
exists. The owner and accounts with full patient scope follow the returned ID.
A personal-scope creator gets a save action and confirmation instead. Creation
alone does not assign a clinician. The API continues to check each patient.
Changing account or grants discards the previous view and drafts. Changing
search discards previous rows, aborts the superseded read and distinguishes an
error from a successful empty result. Governed directory rows omit photo links.
Balances require the projected browse column.

The current governed profile already shares the Classic tab catalog. The owner
journey now opens lazy panels and checks matching HTTP reads at 390 and 1280 px,
including the exact patient in the ortho and invoice queries. This verifies the
integration points only. Lab, ortho and messaging implementations are unchanged.
The clinical timeline, contact consent, stored consent preview and prescription
print preview are separate functions. This patch grants no new signing ability.

## Finance and reporting

At the reference and base revisions the Classic screens and the governed report
and commission readers existed separately. The governed finance entry replaced
the old homepage with scoped shifts and lost the category links. It now reuses
the Classic navigation above the governed shifts. Each link must first pass
`canonicalPageAllowed`. The role-based aggregate homepage stays on the legacy path.

The financial report reuses `readCanonicalFinanceReport`. The protected owner
or an eligible non-reception reader with `reports.financial.view` may enter.
The server independently projects expenses and profit. The governed UI offers
printing only to the owner or an authorized exporter. A change of identity or
grants remounts the report. The full daily closing report remains owner-only.
No general report hub, journal writer or standalone payout workflow is added.

Commission summary, detail and statement use the existing personal or clinic
grants. The server verifies doctor binding. The shell names clinic-wide access
separately from personal dues. Changing scope clears drafts and previous totals.
Date changes invalidate earlier results and failures do not imply zero balances.
Existing currency arithmetic, rates, payout rules and overrides are unchanged.

## Verification

Run the normal production build and the security HTTP suite with its isolated
PostgreSQL 18 target and Chromium. For focused checks use the following files
under `__tests__/security-http/`.

- `canonical-patients-journey.test.ts` covers the directory, duplicate warning,
  exact file, all treatment sections, restricted reads and collection.
- `canonical-patient-finance-journey.test.ts` follows one synthetic invoice
  through collection, receipt, shift, personal and owner commission detail,
  statement and two different accountant projections. The percentage belongs
  only to the disposable fixture. The test verifies a single payment and no DDL.
- `canonical-finance-slices97-98-journey.test.ts` exercises the trial balance
  and the audited receipt and reprint path.
- `classic-finance-browser.test.ts` runs the real components with synthetic HTTP
  responses to test delayed reads and permission refresh. It uses Playwright's
  installed Chromium or the suite's PLAYWRIGHT_CHROMIUM_EXECUTABLE override.

The integrating developer should preserve other entries when applying the small
shared hunks in AppShell, canonical-navigation and staff-session-selection.
