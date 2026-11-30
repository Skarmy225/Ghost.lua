# Lithium Support 1.2

Current deployment uses temporary storage by the owner's choice. Updates preserve a captured encrypted baseline; later Discord changes can still be lost on redeploy. No paid disk is attached.

Support-only replacement prepared for Northflank service `ghost-bot`, project `ghostbot`, team `skelet0narmys-team`, Default environment. Management owner: `863853067460018186`. Original uploaded ZIP is preserved. No production deployment was changed.

## What it does

Private tickets with a form, up to three attachments, explicit AI and account-sharing consent, delayed AI answers, human takeover, transcript-before-delete, and owner-only Discord management. It does not include Ghostbot's keys, payments, purchase roles or account panel, as requested.

## First deployment

1. Use Node 24. The Dockerfile runs as `node:node`, installs from the lockfile, and exposes port 8080 for a private HTTP health check.
2. Set `DISCORD_TOKEN`, `DISCORD_APP_ID`, `DISCORD_GUILD_ID`, `BOT_OWNER_IDS`, `CONFIG_MASTER_KEY`, `DATA_DIR=/data`, and `PORT=8080` privately in the host. Generate a new base64 32-byte master key; keep a separate private recovery copy. Never put tokens or master keys in Git or chat.
3. Attach a single-read/write persistent volume at `/data`, writable by UID/GID 1000. Run exactly one instance with no overlapping/rolling replicas. The application refuses a second writer to the same data directory. Separate disks cannot coordinate writers, so never run two copies against Discord.
4. In the Discord developer portal enable Message Content Intent; leave Interactions Endpoint URL empty. Invite with `bot` and `applications.commands` scopes. Grant only Manage Channels, View Channels, Send Messages, Embed Links, Attach Files and Read Message History. Do not grant Administrator to the bot.
5. Create a support staff role, ticket category and private ticket-log text channel. Explicitly deny View Channel to @everyone on the log channel and allow only staff, the bot and approved owners; administrators always bypass these restrictions. If the owner is not a server administrator, grant this owner access to the support commands in Server Settings > Integrations.
6. Start with AI disabled. Run `/support-admin set` for `staffRole`, `ticketCategory`, and `logChannel`. These are Discord IDs, not names. Run `/support-admin status` to check setup.
7. Add a named DeepSeek key and verified support notes. Test with a private staff ticket before enabling AI. The first saved key enables AI automatically; confirm that customers understand what is shared before adding it.
8. Run `/support-panel` in the customer-facing channel. Run the live acceptance checklist in `MIGRATION.md`.

For a local test, run `node tools/bootstrap.mjs` to create a private `.env` with a random master key. Fill in the IDs/token privately, set `DATA_DIR=./data`, then `npm ci --ignore-scripts` and `npm run dev`. Do not run locally while the hosted bot is using the same Discord application.

## Discord commands

- `/support-admin ai action:View`: lists saved DeepSeek key names; a private selector chooses the key the bot uses. Secret values are never shown.
- `/support-admin ai action:Add`: opens a form with only a key name and API key. The first saved key is used automatically. Further keys can be selected through View.
- `/support-admin ai action:Delete`: asks for a saved name, then requires an owner-bound confirmation. Deleting the active key stops AI until you select/add another.
- `/support-admin ai-edit name:<saved name>`: opens an editable saved name and an empty replacement-key field. Blank key input keeps the current key. Names are case-insensitive and unique. Stale edit forms are rejected.
- `/support-admin set`: staff role, ticket category, ticket logs, support notes, dashboard link and brand colour only. Advanced AI/database fields are hidden.
- `/support-admin status`: active key name, support channels and open-ticket count.
- `/support-admin audit`, `backup`, `recover`: existing owner controls remain.
- `/support-panel`: posts the support panel, owner only.

DeepSeek is fixed for this deployment with a preset model and bounded usage defaults. A key name labels a saved credential; it is not an AI model name. AI assistance is optional per ticket. API keys travel through Discord's form submission and are stored encrypted; they are not prefilled, echoed, or placed in audit records. Users should not send secrets in ordinary messages.

Support notes provide verified product instructions and known fixes to the AI on each answer. They do not execute commands. Supabase is an optional, currently disabled account lookup, not a requirement for ticket support. Its account-sharing form field appears only when that integration is configured. The dashboard link is only a website shortcut, not an AI API URL.

## Persistence, backup and recovery

`/data/state.enc.json` holds AES-256-GCM authenticated encrypted settings, ticket registrations, consent, generation counters, AI attempt counts, short ticket-opening text and the last 100 setting audit records. The master key is kept separately in host secrets. Corrupt data or a wrong master key stops startup instead of silently discarding settings. The scope includes the application and guild IDs.

Back up the state file and master key separately. Shut down the old process before restoring the file. Do not change the encryption key or IDs without an explicit data migration. A healthy shutdown removes `/data/writer.lock`. After a hard kill or host outage, the lock may remain: stop every instance, confirm no process uses that volume, remove only `writer.lock`, and restart. Never remove it to allow concurrent writers. This recovery needs hosting access because an offline bot cannot process Discord commands.

Role/category changes apply to new tickets. Review existing ticket and log permissions manually before retiring a staff role. Restarting preserves ticket settings and counters, but cannot reconstruct registrations if the persistent disk is lost. Old unsigned ticket topics from another installation are not imported automatically.

## Account lookup (optional)

Disabled by default. Do not use a Supabase service-role/secret key: those have excessive privilege. This version accepts only a JWT declaring a dedicated `lithium_support_reader` role. That name is a safeguard, not proof of safe database grants or token validity; Supabase verifies signatures.

Before enabling, a database administrator must provision and verify SELECT-only access to the necessary entitlement columns and execute access to the existing read-only `find_user_by_discord_id(p_discord)` RPC, with no unrelated tables or write functions. It expects that RPC to return a `user_id`, and `entitlements` to expose `user_id`, `plan`, `expires_at`, `hwid_bound_at`, `hwid_reset_at`, `hwid_last_seen_at`. The actual Lithium schema and grants have not been inspected. Ask the developer to validate this integration first. Ticket support works without it.

## Bounded operation and privacy

- Transcripts paginate every message, split into ~1.5 MB files, newest first. At 64 MB the operation stops and retains the channel. A failed upload or changed channel also retains the ticket. Partial upload parts may remain after a failure. Ordinary participants are frozen during closure; server administrators can bypass permissions.
- Attachment links in transcripts can expire. This is a text transcript, not a permanent backup of attached binaries. Export required attachments separately before closure.
- AI gets the saved opening description plus a recent context window (up to 20 messages and about 18,000 text characters), rather than an unbounded history. Full channel history remains in Discord until closure and in the transcript afterwards. No automatic long-term AI summarization is included.
- Up to three recent attachments per answer: text/log/JSON/CSV files <=64 KB, cropped to 6,000 characters; PNG/JPEG/WebP <=2 MB with signature checks when `aiVision=true`. Vision requires a provider/model supporting OpenAI-format image input. Unsupported or expired files are marked unreadable, never silently described as understood. Opening uploads are limited to 4 MB each / 8 MB combined.
- AI is off by default, and each customer must opt in. Account sharing defaults off. Submitted material is sent to the selected provider according to that provider's retention policy. Redaction catches common credential patterns, not every possible secret, personal detail or text embedded in an image.
- Default limits: 20 attempted provider calls per ticket, 100/day (UTC), two concurrent AI operations, 700 output tokens/call, one ticket/user, one creation per user/minute, and 100 open tickets. Failed attempts count. Configure the provider's own spending cap as well; request counts are not dollar limits.
- AI has no tools, write-capable account functions, shell access or management credentials in its prompt. Prompt instructions reduce abuse but cannot guarantee correct or injection-proof answers. Refunds, payments, security warnings and uncertain claims belong with staff.
- Knowledge files reload per answer. Owner `supportNotes` changes take effect without redeploy. Product claims from the original draft were replaced with conservative notes pending your approval.

## Validation

`npm run check`, `npm test`, and `npm audit --omit=dev` passed locally on 2026-11-30 (22 tests, zero known dependency advisories). See `SECURITY-REVIEW.md`. No real Discord messages, tickets or paid AI requests were used. Docker build, actual permissions, provider compatibility and Northflank volume persistence remain to be tested live.
