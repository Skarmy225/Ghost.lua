# Lithium website verification - handoff for Claude on the other computer

## Task and current boundary

Implement the WEBSITE/SUPABASE side of Lithium's native verification. The Discord bot side is implemented in `src/verification.js` and `src/verification-core.js`; it remains DISABLED until the backend passes readiness. This is not Double Counter's proprietary detection service/database. Do not remove Double Counter, remove existing member roles, change support behavior, or post production panels while implementing.

Use the existing website `https://lithium-exec.com`, existing linked-account system, and existing Supabase project `https://osavauxqnqfecpxahwgp.supabase.co`. Inspect the current website checkout and deployed schema before changing anything: the old local website snapshot may differ from the other computer. Do not replace working authentication or accept a Discord ID typed by a customer. Do not create another project/account. No new paid service without the owner's approval.

Bot: app `1547954845154148393`; guild `1522242278624727041`; owner `863853067460018186`. Northflank project `ghostbot`, service `ghost-bot`, team `skelet0narmys-team`, Default environment, repo `Skarmy225/Ghost.lua`, branch `support-bot`. Keep current compute and all secrets/files intact. The bot uses its existing server-only `SUPABASE_SERVICE_ROLE_KEY`; never put this in the website or chat. There is NO need for a publicly exposed Northflank bot endpoint or Discord Members privileged intent.

## User experience and Discord contract

1. Owner: `/admin` -> Functions -> Verification. Choose a safe verified role (existing normal Verified role is `1524158831540572441`, validate current hierarchy). Toggle VPN/proxy/Tor/datacentre/linked-account-device checks and the 7-day Discord account age rule. Check readiness; enable only after backend ready.
2. Owner: `/panel type:Verification` in the desired channel (test channel `1577014118337085682` first). Tickets are `/panel type:Tickets`. Do not place public panels automatically. Existing verification channel is `1542551755924185208`, do not overwrite the other bot's panel or channel overwrites without a reviewed migration.
3. Customer clicks Verify with Lithium. Bot checks whether they ALREADY HAVE THE SELECTED ROLE: that is the server's verification source of truth. If not, bot privately returns a 10-minute link: `https://lithium-exec.com/verify.html#challenge=<43-character base64url token>`.
4. Website signs the customer into their EXISTING account and verifies that account's server-trusted linked Discord ID exactly matches the challenge owner. Allow legitimate existing email/password users to LINK Discord using the existing secure linking flow, without creating an unwanted duplicate account. No purchase/paid plan is required for server verification.
5. After account/security checks succeed, create a durable approved job. Bot polls every 15 seconds and ADDS ONLY its currently selected verified role using Discord's add-role endpoint. It never replaces a member's entire roles array, auto-bans, or revokes existing verification. Website should show completion only after durable bot acknowledgement, not merely after creating a job.
6. If blocked/unavailable, explain a short actionable error and support/review path on the website. Do not automatically create support tickets or DM members. Shared household/IP and uncertain device matches are review cases, never proof warranting a ban.

## Backend endpoint the bot already calls

Deploy Supabase Edge Function `verification-bot`. All requests are POST JSON to `/functions/v1/verification-bot`, headers `apikey: <existing service-role key>` and `Authorization: Bearer <same key>`. This endpoint is SERVICE ONLY, not callable with anon/user credentials. Gateway JWT verification alone is insufficient because ordinary user JWTs also pass it: explicitly authenticate the server credential/role using the platform's supported server-auth mechanism; use constant-time comparison if comparing secrets. Restrict guild to the above configured guild. Do not log request headers/body, bearer tokens or challenge hashes.

Every success response is JSON with `protocol: 1`; failures are non-2xx and contain no secrets. Bot disallows redirects, times out at 10 seconds, caps responses at 64 KB.

Each request includes `action` and `guild_id`. Actions:

- `status`: receives `policy` and `policy_hash`. Validate exact schema and hash, persist the current service-authenticated policy, report real provider/storage/linking readiness. Return `{ "protocol":1, "ready":true, "policy_hash":"<exact accepted hash>" }` ONLY if every enabled check can be enforced. Return ready false if tables/functions/provider/identity binding missing. No fake successful provider result and no empty stubs that say ready.
- `start`: receives `discord_id`, `role_id`, `challenge_hash` (SHA-256 hex of token), `expires_at` (10 minutes), `policy`, `policy_hash`. Atomically invalidate older active challenges for this guild+Discord user and insert this one, with server timestamps and 10-minute maximum expiry. Verify policy matches service-authenticated current policy, role matches it, and enabled=true. Add durable per-user/IP abuse limits; bot also limits starts to 1/30 seconds. Return `{ "protocol":1 }` only after commit. Never store raw token; bot only sends its hash. Never return the Discord ID from a public challenge lookup.
- `poll`: receives `policy_hash`, `limit:10`. Return `{ "protocol":1, "jobs":[...] }`, maximum 10 unacknowledged, unexpired, approved jobs for this guild and EXACT current policy hash. Lease/retry or return idempotently; do not mark delivered before the bot acknowledges. Never include raw IP, cookies, emails, tokens or unrelated account data.
- `ack`: receives `job_id`, `policy_hash`. Acknowledge only same-guild/same-policy previously approved job; idempotent on retries. Return `{ "protocol":1 }`. Persist assignment timestamp and audit outcome. If Discord assignment fails, no ack arrives: permit bounded retries until expiry.

Exact job example (timestamps must be fresh, evidence must come from trusted server checks):

```json
{
  "id":"<random UUID or 16-80 char alphanumeric/hyphen/underscore ID>",
  "guild_id":"1522242278624727041",
  "discord_id":"<challenge-bound linked Discord user>",
  "role_id":"<selected role>",
  "policy_hash":"<exact current hash>",
  "status":"approved",
  "created_at":"<server ISO timestamp within past 10 minutes>",
  "expires_at":"<server ISO timestamp no later than challenge expiry and at most 10 minutes ahead>",
  "evidence":{
    "account_id":"<linked Supabase account UUID>",
    "linked_discord_id":"<same Discord user as job>",
    "linked_account_verified":true,
    "single_use_claimed":true,
    "vpn":false,
    "proxy":false,
    "tor":false,
    "hosting":false,
    "account_conflict":false,
    "device_conflict":false
  }
}
```

Missing/null enabled-check evidence FAILS CLOSED in the bot. VPN/proxy/Tor/hosting fields mean "detected"; false must mean a successful trusted check found none, not provider failure. `account_conflict`/`device_conflict` are false only after real checks. These fields must never be copied from browser JSON. Bot independently checks role hierarchy/safety, identity/guild/role/policy binding, job expiry and Discord account age (7 days when enabled).

Policy canonical key order (hash SHA-256 of compact JSON with these keys in THIS ORDER, no extra keys):
`enabled,role,antiVpn,antiProxy,antiTor,antiHosting,antiAlt,minAccountAge`.
Values are booleans except role (string). Defaults: disabled, role unset, VPN/proxy/Tor/antiAlt/minAccountAge ON; hosting OFF. Node implementation is authoritative: `policyHash` in `src/verification-core.js`. Reject a hash mismatch, unknown fields, wrong types, oversized IDs and dates. Policy changes invalidate pending approvals/challenges rather than grandfathering weaker checks.

## Website/authentication/security implementation requirements

Build `verify.html` using the existing site appearance. Use `Referrer-Policy: no-referrer`, no third-party analytics/scripts on verification, a restrictive CSP compatible with actual site dependencies, escaped text, bounded inputs, same-origin redirects. Raw challenge starts in URL FRAGMENT so it does not appear in origin/access logs or referrers. Remove fragment with history.replaceState immediately after storing only in sessionStorage. Survive OAuth redirect securely; retain the challenge only in sessionStorage, never in the OAuth URL/state in place of the provider's CSRF state. Clear on completion/expiry/logout.

Implement a separate customer-authenticated completion/status function (name is your choice). Validate a real Supabase user JWT with the auth server (`getUser`), do not trust client-provided user UUID, `discord_id`, role, policy, success result, `user_metadata`, or unverified JWT decoding. Derive Discord linkage from validated provider identity or the EXISTING authoritative server-maintained linked-account table. Inspect it rather than guessing its name/columns. Existing bot account lookup uses service-only RPC `find_user_by_discord_id(p_discord)` and expects one `{user_id,discord_id}` result: use compatible authoritative data. Ensure the linked identity cannot belong to two website accounts; changing linkage must use fresh secure Discord authorization and must not silently unlink another user's account.

Atomically lock/claim a live challenge by hash, require linked Discord match, run checks, then transactionally consume challenge and insert one approved/review/blocked decision. Two tabs, two users and replay must never create two approvals. Do not allow arbitrary user JWTs direct table insert/update/delete or call service-only RPCs. Require appropriate Origin/CORS and rate limits on browser endpoints; CORS is not authentication. Client status responses reveal only the requester's own attempt, generic outcomes and approved public links.

Anti-VPN/proxy/Tor/hosting needs real IP intelligence or verified maintained datasets. Choose a provider only after comparing supported features, privacy and cost; obtain approval before paid usage. Do not silently claim all network classes supported if provider cannot check them. Derive IP only from a documented TRUSTED edge ingress header/platform mechanism; discard client-supplied forwarding headers and JSON IP fields. Normalize IPv4/IPv6; handle private/reserved/unknown/error as unavailable, not safe. Keep provider credentials only in Edge Function secrets. Provider calls bounded/time-limited; outage = retry/review, not verified.

Anti-alt: one authoritative linked Discord identity per website account, plus a random first-party device token in Secure HttpOnly SameSite cookie (set by a trusted server and bound/signed). A client-chosen device ID alone is spoofable. Store keyed HMACs of normalized IP/device associations with a server-only secret, not raw network addresses or device fingerprints. Device token matches can trigger review, shared IP alone must not auto-block/ban. Do not treat new device/cookie clearing as proof that no alternate account exists; document detection limitations honestly. Do not read private Discord messages or harvest invasive hardware fingerprints. If this signal cannot be established, readiness for antiAlt must remain false until configured or owner explicitly toggles it off.

Use durable Supabase tables, RLS enabled, explicit revoke for anon/authenticated, narrowly scoped service-only RPCs with fixed search_path and validated arguments. Suggested entities: verification_policy, challenges, decisions/jobs, account/device associations, retention-safe audit. Add unique challenge_hash, guild+challenge/job id, authoritative linked-account uniqueness, row locking/CAS and bounded indexes. No security decision solely in Northflank ephemeral state. No modification of unrelated support tables or disabling existing RLS.

Set a documented short retention (suggest 30 days for pseudonymous associations/audits, challenges 10 minutes + short error investigation window); automated cleanup and an owner-reviewed deletion path. HMAC identifiers still count as personal data: disclose fields/purpose/provider/retention on the website before verification. Do not fabricate a privacy policy or assert anonymity. Bot logs contain only safe error category/status. Never copy secrets into handoff artifacts.

## Required tests and rollout evidence

Test wrong linked Discord, unlinked/email account, forged metadata, stolen link signed in as another user, expired link, double click/tabs, concurrent claim, wrong guild/role/policy, VPN enabled/disabled independence, unavailable provider/DB, spoofed IP header, shared household, device conflict review, no powerful-role selection, role hierarchy, removed/left member, retry after Discord rate limit, ack lost after successful add, and existing verified member with no repeat check. Verify no credentials in browser/source/logs; confirm DB deny access for anon and authenticated users.

Complete the website code, SQL migrations, Edge Functions, configuration and a reviewable diff. Keep production off until tests pass and all enabled providers exist. Test in existing test channel with an authorized consenting account; do not strip existing verified roles to test. Record exact deployed site/backend revisions, migration result, role, enabled toggles, provider and cost. Ask for approval before any new paid cloud resource. Then owner selects role, Check readiness, enables Verification, and deliberately posts `/panel type:Verification` in the intended channel. No claim of end-to-end verification until a real linked account successfully gets the selected role and website sees acknowledgement.

Useful official references: https://supabase.com/docs/reference/javascript/auth-getuser ; https://supabase.com/docs/guides/functions/auth ; https://github.com/discord/discord-api-docs/blob/main/developers/resources/guild.mdx .
