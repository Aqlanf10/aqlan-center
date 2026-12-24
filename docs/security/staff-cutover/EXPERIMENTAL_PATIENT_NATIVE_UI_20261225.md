# Experimental patient workspace restoration

Base: 9beb1b14b3f57e77126c7b8ebc87cde96bc05611. Scope: native patient file navigation, clinical tabs, lab patient panel and orthodontic studio host. No migration, identity switch, provider, deployment or production data.

## Behavior
- Native six top tabs (summary, treatment, today visit, account, prescriptions, files) and eight treatment subtabs are rendered in their familiar order, using the original navigation helper and class names. Unauthorized tabs are absent; section reads are deferred until opened and the principal/scope/grants key remounts on access changes.
- All patient tabs use the canonical file response plus exact grants and scope, not role labels. The patient-specific lab form has a fixed patient; its feed and cost visibility are bound to the server projection. The media and ceph controls keep existing original paths and do not change calibration or data.
- The unified studio uses the canonical grant AND the secondary workspace permissions; no old-session fallback. The read-only workspace does not register editable draft saves. The unsupported legacy AI route is not added.
- Integration dependency: the operations agent exports CanonicalPatientLedger and verifies booking deep links on the canonical appointments screen. This branch is to be combined with that branch before the full build; it does not activate a legacy ledger.

## Verification
Local policy unit tests passed 8/8. Existing browser journeys have explicit tab/subtab entry URLs instead of rendering all sections on initial patient load. Original action, server outcome, privacy, and data-effect assertions are retained. Two added built-app browser cases cover all seven role/account presets across 1280/390px and patient-ledger grant revocation (old session refused, fresh session forbidden, hidden tab and no unauthorized fetch). These require execution on the combined built app with isolated PG; not yet executed. No live clinic data was used.

## Remaining parity constraints
- Reception with identity-only access cannot see clinical data, even a direct link. An operational per-patient visit summary with precise supervised permissions is needed before offering the full original visit workflow to reception; do not add a legacy bypass.
- The material consumption view is limited to the existing scoped read projection. A patient-scoped material mutation is required before restoring dispatch/return actions.
- Current canonical upload grants have a view prerequisite; independent blind upload requires a separate server contract, not a client-only exception.
- Case-linked orthodontic follow-up preserves the original responsible-doctor and ORTHO_FOLLOW_UP service path for admitted users. General appointment grants alone do not admit the independent service and doctor directories; until a narrow canonical directory is available, the linked button is withheld for accounts lacking those reads (not replaced with an unlinked general appointment).
- Studio-specific editable/print controls, cross-tab save guards, original media/calibration and case presentations require the existing full browser acceptance suite. No promise of complete parity until these pass.

Additional built-browser checks compare original media upload bytes byte-for-byte on display/download, verify the same document is shown on the patient file tab, and ensure an identity-only reception account cannot see the files tab, request the original, or download it. The existing calibration-preservation browser journey is retained. Pending execution in integrated CI.
