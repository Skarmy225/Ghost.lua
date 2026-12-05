# Launch work

Updated 2026-12-05. Tasks are ordered by likely implementation size, not reduced feature scope. Runtime verification is required before marking a feature complete.

## First batch

- Bot profile statuses: implemented; local tests passing; deployment/live check pending. `/admin → Bot → Status`: rotating messages, custom text, or no activity. No invented operational claims or user statistics.
- Website changelog → updates channel: implemented; local tests passing; deployment/live check pending. `/admin → Functions → Website updates`: labelled channel picker, enable/pause, source check. Off until explicitly configured. First enable skips existing history. New website versions post without pings, one per five-minute cycle. Uncertain delivery pauses rather than blindly reposting.

## Next, roughly smaller to larger

1. Server rules from an uploaded file: bounded text/Markdown import, preview and owner publish/update; no automatic public posting.
2. Combine log destinations: labelled event types and appropriate staff access; keep sensitive security data out of ordinary Discord logs.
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
