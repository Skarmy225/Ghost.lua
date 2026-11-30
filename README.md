# Lithium Support 1.1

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
7. Configure provider, model, optional image support, provider key, daily cap, and verified product notes. Test with a private staff ticket before enabling AI. Set `aiEnabled=true` only after choosing a model supported by your provider and approving what is shared.
8. Run `/support-panel` in the customer-facing channel. Run the live acceptance checklist in `MIGRATION.md`.

For a local test, run `node tools/bootstrap.mjs` to create a private `.env` with a random master key. Fill in the IDs/token privately, set `DATA_DIR=./data`, then `npm ci --ignore-scripts` and `npm run dev`. Do not run locally while the hosted bot is using the same Discord application.

## Discord commands

- `/support-panel`: owner only; posts the support panel in the current channel.
- `/support-admin status`: private setup/usage status; key presence only.
- `/support-admin set setting:<name>`: opens an owner-bound form, valid for five minutes and one submission. No secret is prefilled or echoed. Empty key input removes the saved key.
- `/support-admin audit`: last 15 management changes, with actor/time/setting name, never values.
- `/support-admin backup`: private download of encrypted state. Recovering it also requires the separately stored host master key and the same application/guild IDs.
- `/support-admin recover`: run inside a ticket created by this installation after interrupted setup or closure. Restores its saved permissions/topic, disables AI, and posts control buttons.

Owner-only management is enforced in code on every interaction and modal submission. Discord administrators do not automatically become application owners. Command visibility is a separate Discord permission; never rely on visibility as the security check.

## Settings

`staffRole`, `ticketCategory`, `logChannel`, `aiProvider`, `aiModel`, `aiKey`, `aiEnabled`, `aiVision`, `aiMaxReplies`, `aiDailyLimit`, `aiCooldownMs`, `supportNotes`, `siteUrl`, `brandColor` (decimal RGB), `supabaseUrl`, `supabaseKey`.

Providers are restricted to `deepseek`, `openai`, `groq`, and `openrouter`. Arbitrary API endpoints are deliberately rejected. Change provider first, then model and key: changing provider clears its previous key and disables AI, preventing accidental key forwarding to another vendor. Changing the Supabase origin clears its old key too.

Private forms still pass through Discord. They are not password-masked or end-to-end encrypted secret storage. An owner can instead set API secrets directly in the host; saved Discord settings take precedence over bootstrap environment settings. Never submit keys as ordinary channel messages or slash-command arguments.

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

`npm run check`, `npm test`, and `npm audit --omit=dev` passed locally on 2026-11-30 (17 tests, zero known dependency advisories). See `SECURITY-REVIEW.md`. No real Discord messages, tickets or paid AI requests were used. Docker build, actual permissions, provider compatibility and Northflank volume persistence remain to be tested live.
