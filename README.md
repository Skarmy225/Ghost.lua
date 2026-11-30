# Lithium Support 1.2

Current deployment uses temporary storage by the owner's choice. Updates preserve a captured encrypted baseline; later Discord changes can still be lost on redeploy. No paid disk is attached.

Support-only replacement prepared for Northflank service `ghost-bot`, project `ghostbot`, team `skelet0narmys-team`, Default environment. Management owner: `863853067460018186`. Original uploaded ZIP is preserved. This repository supplies the existing live service.

## What it does

Private AI tickets with a simple issue form (three common types and Other), optional descriptions for listed types, short plain-text AI replies after customer messages, human takeover, GitHub transcripts before deletion, and persistent owner-controlled Discord management.

## First deployment

1. Use Node 24. The Dockerfile runs as `node:node`, installs from the lockfile, and exposes port 8080 for a private HTTP health check.
2. Set `DISCORD_TOKEN`, `DISCORD_APP_ID`, `DISCORD_GUILD_ID`, `BOT_OWNER_IDS`, `CONFIG_MASTER_KEY`, `DATA_DIR=/data`, and `PORT=8080` privately in the host. Generate a new base64 32-byte master key; keep a separate private recovery copy. Never put tokens or master keys in Git or chat.
3. Attach a single-read/write persistent volume at `/data`, writable by UID/GID 1000. Run exactly one instance with no overlapping/rolling replicas. The application refuses a second writer to the same data directory. Separate disks cannot coordinate writers, so never run two copies against Discord.
4. In the Discord developer portal enable Message Content Intent; leave Interactions Endpoint URL empty. Invite with `bot` and `applications.commands` scopes. Grant only Manage Channels, View Channels, Send Messages, Embed Links, Attach Files and Read Message History. Do not grant Administrator to the bot.
5. Create a support staff role, ticket category and private ticket-log text channel. Explicitly deny View Channel to @everyone on the log channel and allow only staff, the bot and approved owners; administrators always bypass these restrictions. If the owner is not a server administrator, grant this owner access to the support commands in Server Settings > Integrations.
6. Run `/admin`, choose Tickets, and select the staff role, ticket category, and private transcript channel. Maintenance contains Status.
7. Add a named DeepSeek key and verified support notes. Test with a private staff ticket before enabling AI. The first saved key enables AI automatically; confirm that customers understand what is shared before adding it.
8. Run `/panel` in the customer-facing channel. Run the live acceptance checklist in `MIGRATION.md`.

For a local test, run `node tools/bootstrap.mjs` to create a private `.env` with a random master key. Fill in the IDs/token privately, set `DATA_DIR=./data`, then `npm ci --ignore-scripts` and `npm run dev`. Do not run locally while the hosted bot is using the same Discord application.

## Discord commands

- `/admin`: opens or refreshes the same public control panel in the channel where you explicitly run it. Startup never posts panels. Controls check the configured owner on every interaction; no temporary navigation sessions.
- Home has two buttons: Bot and Functions.
- Bot > Setup: website configuration. Bot > Settings: panel colour. Maintenance holds backups, recent changes and ticket recovery.
- Functions > Ticket support > Ticket setup: one dashboard with role/category/log selectors, current values, readiness checks, transcript privacy and bot permission checks. Settings opens one form for maximum open tickets and per-person opening cooldown.
- Functions > Ticket support > AI setup: named keys, select/add/edit/delete. Settings opens one form for daily calls, replies per ticket, reply delay and support instructions.
- Key and setting forms are private, owner/channel-bound, expire in five minutes and cannot be replayed. Secret fields are never prefilled or echoed.
- `/panel`: explicitly posts the supplied Lithium banner panel with Open ticket, Dashboard and Docs. Open ticket shows issue type and an optional description (required for Other). With AI enabled, a supplied description receives the first AI reply automatically; without a description, AI waits for the customer's message.
- Functions > Ticket support has one green AI: On / red AI: Off button. It saves the choice independently of named keys, pauses pending/in-flight AI replies when switched off, and edits tracked help/ticket panels in place. AI-off tickets contain only normal close controls and notify the staff role on opening. Tickets opened in staff-only mode remain staff-only if AI is enabled later; existing AI tickets resume their controls, preserving any staff takeover.
- Screenshot reading is automatic with the selected DeepSeek key. Only the ticket owner's own PNG/JPEG/WebP uploads are sent, with at most three attachments per answer and 2 MB per image. The full image is shared with DeepSeek at high detail; visible secrets cannot be redacted before image processing. Customers should crop or hide sensitive information. Image input uses normal provider token billing. Blurry text must be clarified rather than guessed. Staff, webhook and bot uploads are excluded; normal text chat still works.
- Transcript text is committed to the private `lithium-transcripts` branch of `Skarmy225/Ghost.lua`, using a dedicated repository deploy key mounted at `/run/lithium/github-archive-key`. SSH host keys are verified. No personal GitHub token is stored in the bot.
- The private log shows ticket reference, owner username and closer username on one line, with View transcript and Download buttons. Download verifies staff/owner access and returns the archived TXT as a private Discord attachment; large files are compressed to TXT.GZ, subject to Discord's attachment limit. No GitHub link is shown. Archive or log failures retain the ticket. Attachment links may expire; attachment binaries are not copied to GitHub.
- Request staff stops AI without a private confirmation message, alerts the role in the private staff log once, and edits the original ticket panel to show the notification beneath its buttons. Close confirmation and Cancel also stay inside that panel. Confirmation is actor-bound, expires after two minutes, and cannot be reused. Closing disables controls and freezes normal senders; deletion happens only after archive and log success. Failures restore permissions and show the error in the original panel without posting another ticket message.
- Admin navigation edits its existing message. Forms stay private, and recovery backups are sent privately rather than exposing encrypted credential state on the shared panel.
- Profile image forms accept Discord's private ephemeral-attachment paths as well as ordinary attachments, while retaining the two-host HTTPS allowlist, no redirects and the 4 MB streaming cap.

DeepSeek is fixed for this deployment with a preset model and bounded usage defaults. A key name labels a saved credential; it is not an AI model name. The opening panel discloses DeepSeek assistance before the customer opens a ticket. The AI waits for the customer's first message. API keys travel through Discord's form submission and are stored encrypted; they are not prefilled, echoed, or placed in audit records. Users should not send secrets in ordinary messages.

Support notes provide verified product instructions and known fixes to the AI on each answer. They do not execute commands. Supabase is an optional, currently disabled account lookup, not a requirement for ticket support. New tickets never share account data. The dashboard link is only a website shortcut, not an AI API URL.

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
- Up to three recent attachments per answer: text/log/JSON/CSV files <=64 KB, cropped to 6,000 characters; PNG/JPEG/WebP <=2 MB with signature checks when `aiVision=true`. Vision requires a provider/model supporting OpenAI-format image input. Unsupported or expired files are marked unreadable, never silently described as understood. Attachments are sent directly in the ticket channel.
- AI requires a saved active key. The opening panel discloses AI use before the customer clicks Open ticket. Account sharing stays off. Submitted material is sent to the selected provider according to that provider's retention policy. Redaction catches common credential patterns, not every possible secret, personal detail or text embedded in an image.
- Default limits: 20 attempted provider calls per ticket, 100/day (UTC), two concurrent AI operations, 700 output tokens/call, one ticket/user, one creation per user/minute, and 100 open tickets. Failed attempts count. Configure the provider's own spending cap as well; request counts are not dollar limits.
- AI has no tools, write-capable account functions, shell access or management credentials in its prompt. Prompt instructions reduce abuse but cannot guarantee correct or injection-proof answers. Refunds, payments, security warnings and uncertain claims belong with staff.
- Knowledge files reload per answer. Owner `supportNotes` changes take effect without redeploy. Product claims from the original draft were replaced with conservative notes pending your approval.

## Validation

`npm run check`, `npm test`, and `npm audit --omit=dev` passed locally on 2026-11-30 (22 tests, zero known dependency advisories). See `SECURITY-REVIEW.md`. No real Discord messages, tickets or paid AI requests were used. Docker build, actual permissions, provider compatibility and Northflank volume persistence remain to be tested live.

## AI request and transcript replay

The active named key authenticates HTTPS POST requests to `https://api.deepseek.com/chat/completions`; it is not inserted into the prompt. Preset model `deepseek-flash`, temperature 0.3, thinking disabled, maximum response 250 tokens, request timeout 45 seconds. The Discord token and repository deploy key are never sent to DeepSeek.

Each request includes the system support/safety instructions, up to 12,000 characters from knowledge.md plus saved support notes (up to 3,500), the opening issue/description, and recent customer/bot messages. The bot fetches the latest 100 Discord messages and considers the newest 20 before filtering for the customer and bot; recent text has an 18,000-character budget, customer text up to 6,000 per message and ordinary bot replies up to 1,900. Up to three attachments are considered per answer. TXT/LOG/JSON/CSV files must be at most 64 KB and contribute at most 6,000 characters each. Image reading is off in the fixed DeepSeek profile. The website is a literal reference only, not a browsing integration. New tickets never share account information. Archives and other tickets are never used as AI context. Staff participation or human takeover cancels AI; configured call limits count attempts, including provider errors.

New archives contain a readable TXT file and a structured JSON snapshot in one Git commit. The log message gains a signed View transcript button. Support staff can click it to create a private read-only channel in the configured ticket category, with archived names, available avatars, original timestamp labels, content, embed text and attachment links. It is an explicitly labelled replay; Discord assigns new message IDs/timestamps and webhook messages retain the app indicator. Buttons from old conversations are not reactivated. Expired attachment/avatar links cannot be recreated. Legacy TXT archives can be replayed as text without claiming original avatars/layout. At most three views are open at once; they can be closed by the viewer/owner and expire after 30 minutes. Replay channels do not feed the AI. No view is created automatically.

Bot > Avatar and banner offers global and per-server image uploads. A server avatar/banner overrides the global image; no image changes until an owner uploads a supported file. The application icon is separate from the bot user profile.
