# Replace Ghostbot with Lithium Support

## Confirmed scope

Support tickets only. Owner: `863853067460018186`. Existing target: team `skelet0narmys-team`, project `ghostbot`, Default environment, service `ghost-bot`. No replacement project is needed. The previous Ghostbot source/configuration archive remains at `Ghostbot-backup-2026-11-30.zip` in the parent workspace. Its secret values are Windows-account bound and predate any token rotation.

## Information needed from you

1. Target Discord server ID. Confirm whether it is the previous `1522242278624727041` or a different Lithium server.
2. Discord application ID: reuse the existing application and rename it Lithium, or use a new Lithium application. A new app needs a new invitation. The deployed token and application ID must match. The old application ID observed earlier was `1547954845154148393`; confirm before reusing it.
3. A fresh bot token, entered privately into Northflank secrets. The earlier Ghostbot credentials appeared in tool output; do not reuse an exposed token. Never send tokens through this chat. Application name/avatar and intent switches are managed through Discord's developer portal.
4. Support staff role ID, ticket category ID, private transcript text channel ID, and the channel ID where the panel should go. You can configure the first three via private `/support-admin set` forms after bootstrapping. Publishing the panel is an explicit Discord action to perform once you select its channel.
5. AI provider and model, a provider-side spending limit, whether to enable screenshot analysis, and your verified product/support/refund rules. Enter the API key later through the owner form or directly in the host. AI is optional: staff-only tickets work without a key.
6. A Git repository/branch to hold the hardened source, linked to Northflank. Recommended: a dedicated Lithium repository; specify whether updating `Skarmy225/Ghost.lua` instead is intended. Keep the old revision reachable for rollback.
7. Optional account integration: administrator access to inspect the actual Supabase schema and provision/test a dedicated read-only role. No database key is required for basic support.
8. Final approval of the concrete source revision, service changes and cost before the live switch.

## Proposed configuration for review

- Reuse `ghost-bot` in the existing project and environment; deploy this source as a combined service.
- Build context: repository root containing this package. Dockerfile `/Dockerfile` (if storing the enclosing folder, context `/support-bot` and Dockerfile `/support-bot/Dockerfile`).
- Exactly one instance, existing `nf-compute-10` (0.1 vCPU, 256 MB) as an initial low-volume plan. It has not been load-tested; increase resources only after observing real usage and getting approval for the changed cost.
- One 1 GiB single-read/write persistent volume mounted `/data`, group-writable by `node:node` / GID 1000. If that size is not offered to this team, quote the minimum available size before creating it.
- Private HTTP port 8080, health check `/`. No public web panel or internet-facing administration endpoint is needed.
- Host secrets: fresh bot token and a privately generated random master key. Owner ID and application/guild IDs are bootstrap settings. Keep AI disabled for the first live test.
- When reusing the Discord application, inventory old Ghostbot slash commands and approve their exact removal list at cutover. The new support build upserts its own commands and does not silently erase old commands.
- Stop old bot before activating this version. Avoid overlapping deployments. Do not remove the original archive, remote old commits or Discord resources.

## Expected costs (checked 2026-11-30)

The public Northflank plans API reports `nf-compute-10` at $2.70/month, with an hourly field rounded to $0.004/hour (about $2.92 over 730 hours). Public disk pricing is $0.11657/GiB/month. Budget roughly $3/month base hosting for this configuration, plus builds, network egress, taxes and AI-provider usage; team credits/free allowances may change actual billing. Checkout/team-specific quotes take precedence. Do not promise a fixed total or a free deployment.

Sources: https://api.northflank.com/v1/plans and https://northflank.com/pricing . AI is billed separately under the chosen provider's model pricing. Provider-side limits matter; the bot caps call counts, not dollars.

## Live acceptance before calling the replacement working

1. Confirm the correct team, environment, source commit, app identity and one active instance; readiness is healthy only while the gateway is connected and commands registered.
2. Verify owner management succeeds and an ordinary user and unrelated administrator cannot manage it. Check private responses and no key echoes.
3. Verify ordinary members cannot view each other's tickets/logs. Test duplicate clicks and simultaneous forms.
4. Test staff-only and AI-consented tickets, account sharing off/on only if integrated, text logs and supported screenshots. Check provider usage/caps.
5. Trigger staff takeover during an AI response and ensure no later AI message is posted.
6. Generate over 100 test messages, close the ticket and inspect every transcript part. Force a log-upload permission failure and verify the ticket remains intact.
7. Change a setting, restart normally, and verify encrypted settings, ticket registration and call counters survive. Exercise encrypted backup/recovery on a separate test copy.
8. Only after these checks report VERIFIED FIXED. Until then: CODE PATCHED - NOT VERIFIED for live behavior.

## Rollback

Stop Lithium first, preserve its encrypted disk and master key, and select the previously recorded Ghostbot source/build revision. Restore the earlier service settings only after reviewing the full environment/port maps; Northflank map/array updates can replace existing values. Use newly rotated credentials, not stale archive tokens. Reverting to Ghostbot restores its old features rather than adding them to Lithium. This requires an explicit change plan and your approval.
