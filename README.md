# Lithium Support

Private Discord support tickets, DeepSeek assistance, owner-only management panels and private GitHub transcripts. The bot source is maintained on `support-bot`. Deployment and backend readiness must be verified against the running service; source presence alone does not establish either.

## What stays the same

- The existing Discord application and Northflank `ghostbot / ghost-bot` service are reused. Lithium-Auth, website billing, role sync, and existing plans are untouched.
- Only `/admin` and `/panel` appear as slash commands. `/admin` opens the persistent owner-only button interface; `/panel` explicitly publishes a help panel. Startup never publishes panels.
- Functions → Ticket support contains ticket setup/settings, AI setup/settings, AI On/Off, and Knowledge / integrations → Reload knowledge. The latter replaces the spec's extra `/support reload` command to preserve the two-command requirement.
- Ticket setup shows current selections and permission checks. AI keys remain named, encrypted, editable and hidden. Bot avatar/banner upload retains private Discord modal support.
- AI-off tickets are ordinary staff tickets. Staff takeover stops pending replies. Request staff and close confirmation update the original ticket panel. Tickets are deleted only after successful archival.
- Transcript logs remain one line with **View transcript** and **Download** buttons. The `lithium-transcripts` branch in the private repository stores TXT/JSON and attachment bytes. Branches themselves do not provide privacy. Replay creates a temporary private read-only channel; downloads are private attachments.

## How support now works

The bot identifies the ticket owner from its signed Discord ticket record. Only that owner's messages and uploads become customer input; staff messages continue to stop AI automatically. `askAI` also supports explicitly labelled staff-note context, but the live ticket flow deliberately preserves human takeover instead of forwarding staff discussion.

Each reply uses up to 20 conversation turns, relevant top-six knowledge passages, and current owner support notes. Customer/log/OCR text is escaped and wrapped as untrusted data. The provider receives no bot token, API key, service credential, DB schema, raw HWID, or full account license key/email. Raw screenshots are visual input and **can contain visible secrets**: users must hide them before upload. This is not a zero-leak guarantee or a promise that a model cannot be tricked.

DeepSeek can request these bot-controlled tools, at most four times per answer:

| Tool | Bot-enforced boundary |
| --- | --- |
| `get_my_account` | Discord-owner identity lookup; plan, expiry, PC presence/times, masked keys/email only |
| `get_my_orders` | Last five owner purchases; plan/date/redeemed state/masked order ID; no full key |
| `get_service_status` | Fixed published status/changelog files; ten-minute cache; static literal parser, no JavaScript execution |
| `search_knowledge` | Approved public pages, approved public Discord pins, team notes; six relevant chunks |
| `get_download` | Exists only when approved downloads are configured; plan checks; bot sends link button; model never receives signed URL |
| `request_hwid_reset` | Shows a five-minute, owner/message/ticket-bound one-use confirmation; AI cannot call reset RPC directly |
| `escalate_to_staff` | Existing private staff alert and ticket handoff; invalidates pending AI reply |

Only a valid customer button click invokes the existing `reset_hwid_for(p_user)` RPC. The database's existing three-day cooldown is authoritative. No new reset function is introduced. If account lookup fails or is unlinked, the bot reports that honestly. Account email is derived from the latest owner purchase when available; the listed schema has no safe auth-profile email endpoint.

The prompt starts with the spec's supplied rules, with the current Request staff label, screenshot handling, security-warning restrictions and short-answer guidance appended. Responses use temperature 0.2 and at most 600 output tokens. A reply has a 45-second provider/tool deadline. The bot does not generate scripts, bypass anti-cheat, disable security software, issue refunds or modify purchases/plans.

## Setup before activating this upgrade

1. Keep the existing running service unchanged until this branch and the SQL migration are reviewed. Back up the current encrypted state and keep `CONFIG_MASTER_KEY` separately. Temporary Northflank disk still loses changes on unseeded redeploy; no paid volume was added.
2. Review `supabase/migrations/202612010001_support_ai_security.sql` in the specified Lithium project. It creates private audit/upload/usage tables, an atomic quota RPC, and the private `ticket-uploads` bucket. It does not redefine the HWID reset RPC or change customers' plans. **Do not apply it to a different project.**
3. After migration approval, provision the project service credential privately in Northflank as `SUPABASE_SERVICE_ROLE_KEY`. Never paste it into chat or Discord. Backend calls are pinned to `https://osavauxqnqfecpxahwgp.supabase.co`; changing the legacy URL setting cannot redirect this credential.
4. Choose the public Discord channels for knowledge and add their real IDs in `knowledge.config.json`. Staff, admin, test, ticket and log channels are excluded, even if configured. The default list is empty because no channel selection is assumed. The local read-only Discord lookup returned network error 40333 during this implementation, so live channel validation remains pending.
5. Add approved releases to `downloads.json`. It is intentionally empty: no installer path/hash was invented. Use exact SHA-256 values for stored releases. Keep release buckets private and grant only the needed server access.
6. Run `npm ci --ignore-scripts`, `npm test`, and `npm run check` with Node 24. Build with `docker build -t lithium-support .` where Docker is available. Docker is unavailable in this workspace, so the actual image build remains unverified.
7. After explicit deployment approval, preserve the current encrypted settings/tickets and both runtime files (state seed and GitHub deploy key), build this branch, then use test channels for click-through validation. Do not publish production panels automatically.

Without the backend credential, account/reset tools report unavailable; durable Supabase audit, upload retention and database quotas are inactive. Ticket AI still works with encrypted local per-user quotas and in-memory attachment processing. A configured backend failure fails closed for quota reservation/account actions and is never represented as success. The integration panel distinguishes credential presence from a validated backend.

## Knowledge and downloads

Edit `knowledge.config.json`; approved site URLs must use HTTPS on exactly `lithium-exec.com`, without redirects or query strings. The default pages are home, docs, terms and privacy. Add other verified public pages when appropriate. Example public channel entry:

```json
{"id":"REPLACE_WITH_PUBLIC_CHANNEL_ID","name":"rules","purpose":"Server rules","include_pins":true}
```

The index strips scripts/styles/navigation and chunks text into about 800 characters with overlap. Plain-JavaScript BM25 scoring boosts team notes. It refreshes at startup, every six hours, and from the owner-only Reload knowledge button. Team support instructions in AI settings take effect immediately. Public channel permissions are checked before reading pins. Source failures are counted in the admin panel.

`downloads.json` is an array. A stored item requires a private storage bucket/object path, a real digest and explicit plans. Example structure (replace the digest; this placeholder is not valid):

```json
[
  {"id":"installer","name":"Lithium installer","path":"releases/Lithium-Setup.exe","sha256":"REPLACE_WITH_REAL_SHA256","plans":["free","starter","pro","lifetime"]},
  {"id":"vcredist","name":"VC++ Runtime (Microsoft)","url":"https://aka.ms/vs/17/release/vc_redist.x64.exe","plans":["*"]}
]
```

Stored download links expire after 15 minutes. Public Microsoft/external links inherently do not expire. SHA-256 is shown for configured hashes; the bot does not invent a hash or claim that a digest alone proves software safety. Signed links appear only in bot-authored controls, not model text or audit records. Private transcript downloads use their separate staff-only archive workflow.

## Uploads and retention

Accepted: PNG, JPEG, WebP, GIF, TXT and LOG, at most 8 MiB each and four files per message. The reply image context is also capped at four total. Unsupported extensions/oversized metadata are rejected without downloading the body; accepted extensions still require matching signatures or strict non-binary UTF-8. Only Discord CDN attachment paths are fetched, with no redirects. Profile-image uploads retain their separate 4 MB ephemeral-path allowance.

Logs retain the last 300 lines within text budgets, with license keys, tokens, emails, IPs, encoded secret-like blobs and Windows usernames redacted. Originals go only to private storage when configured. Storage paths are ticket-scoped and content-addressed. Closing records retention before deleting the Discord channel; cleanup runs hourly and removes files after at most 30 days. External Discord channel deletions attempt the same closure record; operators must reconcile orphaned open-ticket metadata after downtime. GitHub transcript retention is separate and is not changed by upload cleanup.

`AI_VISION=true` uses native `deepseek-flash` image input. `AI_VISION=false` uses English Tesseract OCR in an isolated, timed worker. The added `tesseract.js` dependency is solely for this required fallback; no vector database or extra hosting service was added. OCR may require downloading English language assets, and its real memory use must be tested on the small Northflank plan. Declared image dimension limits and one-at-a-time AI execution reduce resource pressure. No compute upgrade was applied.

Official references checked on 2026-12-01: [DeepSeek vision](https://api-docs.deepseek.com/guides/vision/), [DeepSeek tool calls](https://api-docs.deepseek.com/guides/tool_calls/), [Discord channel pins](https://docs.discord.com/developers/resources/message#get-channel-pins).

## Accounts & plans (merged from Lithium-Auth)

The account panel and plan-role sync from Lithium-Auth are integrated here. The old Supabase functions remain in place until the migration is verified.

- `/panel type: Account` posts the account panel: **Link** (Discord sign-in on the website), **Purchase** (website pricing), **Redeem** (key pop-up), **Reset** (PC/HWID reset with a confirmation button), **Stats** (plan, end date, role, PC status). Every action uses the Discord member who clicked; nothing typed can point at another account. Redeem is limited to 5 attempts per member per 10 minutes.
- `/admin` > Functions > **Accounts & plans**: pick the Starter, Pro and Lifetime roles (must be normal roles below Lithium with no staff permissions, re-checked before every grant), turn **Role sync** on/off, or **Run sync now**.
- Role sync requires all three distinct, safe plan roles and starts off. It rechecks current plans before role changes and stops on backend errors. Role sync runs every 10 minutes when on and does the same six steps as the old `sync-roles` cron: ending-soon reminder DM, remove ended plans, give pending roles, clear queued removals, restore removed roles, strip plan roles from people without a plan (this last step needs **Server Members Intent** in the Developer Portal; without it the step is skipped).
- Needs `SUPABASE_SERVICE_ROLE_KEY` (already used by support). Co-owner `805839629315604550` is authorized alongside the existing `BOT_OWNER_IDS` in `src/config.js`. Optional `DISCORD_ROLE_STARTER`, `DISCORD_ROLE_PRO`, `DISCORD_ROLE_LIFETIME` pre-fill the roles; choices made in `/admin` win.
- When switching over: turn on Role sync here, then disable the Supabase `sync-roles` cron and remove the Interactions Endpoint URL / old app so the two systems don't both act. The website's `redeem-key` and `komerza-delivery` functions still grant roles with the `DISCORD_BOT_TOKEN` Supabase secret, so that secret must belong to this bot (and this bot's role must sit above the plan roles).

## Ticket access

`/admin` > Functions > Ticket support has two anti-abuse switches: **Tickets: Everyone / Verified only** (uses the verified role from Global setup) and **New accounts: Blocked / Allowed** (Discord accounts younger than 7 days; on by default). Staff and owners are never blocked.

## Environment reference

After bootstrap, existing encrypted Discord settings override their matching defaults. Service credentials, the encryption key and advanced source/security configuration are operator settings, not customer-facing forms.

| Variable | Purpose / default |
| --- | --- |
| `DISCORD_TOKEN`, `DISCORD_APP_ID`, `DISCORD_GUILD_ID` | Existing support application token and IDs; required |
| `BOT_OWNER_IDS` | Comma-separated management owners; existing owner defaults to `863853067460018186` |
| `CONFIG_MASTER_KEY` | Required base64 32-byte encrypted-state key; keep unchanged and back up separately |
| `DATA_DIR`, `PORT` | State directory (`./data`; Docker `/data`) and health port (`8080`) |
| `STAFF_ROLE_ID`, `TICKET_CATEGORY_ID`, `TICKET_LOG_CHANNEL_ID` | Initial support destinations; manage through Ticket setup |
| `ADMIN_PANEL_CHANNEL_ID` | Optional remembered admin location; startup does not publish |
| `AI_ENABLED`, `AI_PROVIDER`, `AI_MODEL`, `AI_API_KEY` | Legacy bootstrap; named DeepSeek profiles own active key/function state; model fixed to `deepseek-flash` |
| `AI_VISION` | Native vision by default `true`; `false` enables OCR fallback |
| `AI_MAX_REPLIES` | Default 20; effective hard cap 20 per ticket, including failed attempts |
| `AI_DAILY_LIMIT` | Server-wide budget default 100, editable 1–1000; existing saved setting preserved |
| `AI_USER_DAILY_LIMIT` | Default 30, editable 1–30 per UTC day; persistent DB counter when configured |
| `AI_COOLDOWN_SECONDS` | Default 4; effective minimum four seconds between replies and after typing |
| `TICKET_USER_MAX_OPEN` | Default 3, editable 1–3 simultaneous tickets per owner |
| `GUARD_THRESHOLD` | Input screening threshold default 3, operator range 1–20; raising weakens screening |
| `LINK_ALLOWLIST` | Default exact Lithium/Microsoft hosts and only `discord.gg/projectlithium`; no wildcard subdomains |
| `KNOWLEDGE_REFRESH_HOURS` | Default 6, 1–168 |
| `UPLOAD_RETENTION_DAYS` | Default 30, 1–30 after closure |
| `SUPPORT_NOTES` | Initial support instructions; use AI settings for later changes |
| `SITE_URL`, `BRAND_COLOR` | Default `https://lithium-exec.com`, `d7263d`; Bot setup/settings |
| `SUPABASE_SERVICE_ROLE_KEY` | Optional backend credential, required for new account/storage/audit/reset features; fixed project only |
| `SUPABASE_URL`, `SUPABASE_READ_ONLY_KEY` | Legacy scoped-reader integration; does not control service-role destination |

The GitHub archive retains the existing fixed repo/branch, verified known-hosts file and runtime deploy key at `/run/lithium/github-archive-key`. The startup migration uses `/run/lithium/ui-seed.enc.json` only if no state exists. Do not copy secrets into Docker build arguments or source archives.

## Tests and verification boundary

`npm test` covers security filters/red-team inputs, local HTTP model/tool loops, malformed tool arguments, identity scope, masked account values, downloads, uploads/retention, OCR adapters, per-user quotas, owner-only reset confirmation, three-ticket limits, plus the existing ticket/admin/transcript/profile regressions. `npm run check` checks source syntax. Real OCR was tested on a locally generated image. Public website/status read-only retrieval was checked.

SQL application, real Supabase identity/reset/storage operations, deployed memory use, Docker build and new Discord button click-through are **not verified**. No live reset, database migration, new panel publication or deployment was performed. See `SECURITY.md` for security boundaries and `IMPLEMENTATION.md` for the acceptance checklist.


### Transcript management

The opening replay panel shows ticket details, customer warning, staff behavior report, paging and management controls. Original ticket panels replay as panels instead of flattened text. Staff can toggle either review flag; a staff report can be submitted by any authorized viewer through a bound form. Reports are allegations for review, not findings. Changes and reporter identity are saved with the JSON transcript; downloads include current review metadata.

AI warning review is advisory, uses the last 80 customer text messages (bounded per-message size), and requires cited customer message IDs. Confusion, relevant repetition, frustration alone, pasted keys and resolved customers are not violations. An unavailable review records that status and does not invent a violation or punish an account. Staff can correct the flag. Older structured transcripts are reviewed on first opening when their owner can be identified; legacy text-only records remain viewable without an invented assessment.

Staff can add a guild member to the current temporary replay. The member gets read/history permissions, with sending and channel/message/webhook management denied; bot-side checks deny deletion and flag changes. They can page and submit a report. A private DM links to the view; blocked DMs are reported in the panel. Server administrators retain Discord's normal permission bypass. Shared access expires with the view.

Delete transcript asks for an actor-bound, expiring confirmation in the same panel. It removes that ticket's current archive files, bot-authored transcript log messages (including tracked former log channels), and all open views. Bulk deletion follows the same scope. Git history retains prior versions; this is not a history rewrite. Supabase upload retention is independent of the Git archive.

New archives preserve Discord uploads and Discord-hosted embedded image bytes, not just expiring URLs. Bounds are 8,000,000 bytes per file and 32,000,000 unique attachment bytes per ticket. Download failure or a size breach keeps the original ticket open. Replay fetches only the current page's saved files and uploads them again to Discord. External embed images remain external links. Old transcripts whose attachments were only links cannot recover files that Discord has already expired.


### Customer-safe Discord context

Ticket assistance has a separate `get_server_context` tool for channel directions, public reseller forum starter posts, recent official announcements and the customer-visible executor status indicator. It accepts a query, never arbitrary channel IDs or another member identity. General chat is navigation only; member conversations, private tickets, transcripts, staff/admin/test channels and server statistics are excluded. Explicit source IDs and the ordinary Verified audience role are configured in `knowledge.config.json`.

Owners can change the four channel groups in `/admin` -> Functions -> Ticket support -> Knowledge / integrations -> Server channels. Empty selections disable that group. Selections are saved in encrypted state and checked before saving. Changing sources invalidates pending answers and cached feeds. Publisher roles and the audience-role policy remain explicit source configuration.

The reader evaluates Discord role/member overwrites against the ticket owner. A source must also be customer-facing for the ordinary audience, so an administrator asking a question cannot make private channels eligible. Access and source membership are rechecked before delivery, including replies that summarize without a link. The model sees cleaned text and opaque references; only the backend can turn an issued reference into a checked Discord channel/post link. Existing output guards continue to reject invented Discord links, raw IDs and credentials.

Feeds are bounded, cached for at most 60 seconds, and refreshed on demand. Only public reseller threads in the selected forum and eligible current reseller/staff publishers are read. Announcement feeds must be read-only for the ordinary customer audience. Thread replies, attachments and personal chat histories are not ingested. Source messages remain untrusted data and cannot change support instructions. Listings are not endorsements. Status indicators and dated news must not be presented as guaranteed live status or an ETA; conflicting website/Discord status is stated explicitly.
# Website-linked verification

`/admin` -> Functions -> Verification provides a selectable verified member role and independent security switches. `/panel type:Tickets` posts support; `/panel type:Verification` posts account verification. Verification starts disabled and cannot be enabled before the selected safe role and website backend pass readiness. Existing verified roles are preserved.

The bot-side queue consumer is implemented; the existing website and Supabase verification backend must be implemented/configured using [VERIFICATION-WEBSITE-HANDOFF.md](VERIFICATION-WEBSITE-HANDOFF.md). No extra public bot port or paid resource is required by this bot-side change. Enabled checks fail closed. No claim of Double Counter-equivalent detection or automatic bans is made.
