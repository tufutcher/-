# Drawclub management workspace rollout
This branch retains existing report tables, legacy artwork poster, XP ranking and annual/achievement logic. No production data migration has been run with this branch.

## Rollout
1. Existing Owner migration and per-date challenge migration must already be applied.
2. Copy `supabase-weekly-workspace-preflight.sql` into SQL Editor and run it unchanged. It combines the migration and the synthetic smoke test and always rolls back. If that succeeds, run `supabase-weekly-workspace-migration.sql` unchanged during a short maintenance window. Old multi-request reports can no longer edit report rows directly after this migration; refresh/use the new frontend immediately after deployment.
3. Run `supabase-weekly-workspace-smoke-test.sql` in SQL Editor as database administrator. It creates a synthetic member and report, asserts transaction save, placeholder synchronization, idempotency, version conflict and no implicit deletion, then rolls back. Never change the test's ROLLBACK. This requires an existing Owner.
4. Merge after migration and smoke test succeed. Refresh the site and log in as Owner and ordinary Admin. Use a test report, verify role screens, table/member views, Shift ranges, undo, custom XP, network retry and roster / website-day merge, legacy editor and rankings. Do not delete real user data when testing.
5. Run two tabs using different accounts: save A, then attempt B from an older revision. B must retain its draft and refuse to overwrite A. To reconcile B, copy its current table/JSON before reloading; compare and apply needed cells to the current report.

## Design
- One save RPC with version digest and request receipts. Table locks are transaction-scoped; save may wait for concurrent writes. Idempotent retries reuse the exact request ID and payload. Receipts are not automatically purged.
- Browser-local drafts are account/report scoped and are **not** server backups or cross-device synced. Keep the browser data; export JSON or tab-separated grid for a separate copy. Conflicts are blocked, not automatically merged.
- Existing real check-ins are read by Shanghai calendar day and can be explicitly merged into the current reporting dates. They are never deleted by grid editing. Only unclaimed, image-free synthetic placeholders may be removed during synchronization. Existing claimed check-ins block explicit removal of their report item.
- Direct old report writes and old per-item sync/remove RPC grants are revoked; legacy editor uses the same new transactional API.
- Owner role management requires fresh password auth; cannot modify the Owner role. Member join date edits compare original values.
- Original tools use their existing dialogs; primary data-entry, member, role and export pages are embedded directly in the workspace.
- Local model tests: `node --test tests/weekly-workspace.test.mjs`. A mock browser fixture is included at `tests/mock-workspace.html` for local HTTP-served UI checks; it never calls Supabase. Real PostgreSQL and a browser runtime are not available in the development container, so live SQL/visual and role verification remain deployment gates.
