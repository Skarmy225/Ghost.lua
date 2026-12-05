# Launch work

Updated 2026-12-05. Tasks are ordered by likely implementation size, not reduced feature scope. Runtime verification is required before marking a feature complete.

## First batch

- Original "pretty statuses" task meant emoji/style changes to stat displays; user confirmed it was already completed. Do not redo it.
- Extra bot profile statuses: deployed in 8b742f8; live health checked. `/admin → Bot → Status`: rotating messages, custom text, or no activity. No invented operational claims or user statistics. The user requested keeping this extra feature.
- Website changelog → updates channel: deployed in 8b742f8; live source fetch checked; no public test announcement sent. `/admin → Functions → Website updates`: labelled channel picker, enable/pause, source check. Off until explicitly configured. First enable skips existing history. New website versions post without pings, one per five-minute cycle. Uncertain delivery pauses rather than blindly reposting.
- Server rules styling/upload: deployed in 66657d3; 226 tests passed. Live Discord API accepted the styled sample in the existing test channel, updated that same message, and removed it; health 200. Actual rules remain unconfigured/unpublished. Owner-bound upload, preview, explicit publish, update-in-place and confirmed removal. Accepts UTF-8 TXT/Markdown, up to 16 KB; formatted panel must fit 3,800 characters and at most 24 paragraphs/headings. Oversized content is rejected without truncation. Example only: `examples/server-rules.md`; never publish examples automatically. Discord UI appearance and a real owner file-upload interaction still need user review; API acceptance is not a visual check.

## Next, roughly smaller to larger

2. Global setup and detailed audit history: deployed in 3549c68, with owner-private history hardening in the next patch. 235 tests; live SQL RLS/runtime append-only/idempotence checks passed. Six layouts accepted by Discord; runtime database write, preserved roles/destinations and native audit access confirmed. Temporary test-channel rename/restore captured by the actual worker with correct actor and before/after names; original name restored. Shared roles and staff/transcript/request destinations; duplicate function selectors removed. Existing verification format preserved; other new notification categories default off. Backend-only audit table, bounded encrypted retry buffer, private member search/export. No automated suspicion score or rollback is included. History is evidence for review; arbitrary DMs/full message contents/network data are not collected by this feature.
3. Roblox update tracker: detected client changes and timestamps; do not infer Lithium compatibility from a Roblox version change.
4. Ticket member summary: website identity, plan, expiry and relevant support history; role-based visibility and manual refresh.
5. Suggestion collection: member submissions, deduplication, votes and staff digest; no AI expansion outside support without an explicit decision.
6. AutoMod: native Discord rules where possible, test exclusions, staff actions and auditable controls.
7. Moderator management panels: action permissions, hierarchy checks, confirmations, audit and recovery.
8. Key lifecycle tracking: masked identifiers, issue/redeem/revoke history; preserve purchase/audit relations rather than deleting records blindly.
9. Discord customer panel: reuse the existing website-backed account system; self-only operations and hosted checkout.
10. Member investigation summary: linked website account, purchases, violations, accessible Discord history and security signals; separate moderator and owner access. Never expose raw credentials or other members' private data. A Discord bot cannot read arbitrary DMs or obtain a hardware ID from Discord.

## Deferred by user

- Lithium Alt bot merge and account integration: deferred now.
- Supabase dashboard/MCP authentication: deferred now. Existing runtime credentials are preserved.
- Finish verification: another implementer owns this work. Do not edit concurrently. Privacy requirements include exact Discord/account binding, expiring one-use links and no access to another person's verification results or network/account data.
- Documentation setup: last.

## Website release format

`changelog-data.js` is the shared source. Keep `window.LITHIUM_CHANGELOG = [...]` with JSON-compatible data (double-quoted keys/strings, no executable code, no trailing commas). Use a new unique version for each announcement. Updating an existing version does not send a second announcement. Fields: version, ISO date, title, items. The dashboard continues reading the same array.

No additional paid infrastructure is needed for the first batch. Configuration uses the bot's existing encrypted durable store.
