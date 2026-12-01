# Historical review — earlier ticket-only release

See SECURITY.md and IMPLEMENTATION.md for the current tool-using upgrade and verification limits.

# Security review and evidence

Static review and local simulated tests, 2026-11-30. This is not a security certification or a live deployment test.

| Original weakness | Implemented control |
| --- | --- |
| Last 100 messages called a full transcript | Paginated history, split uploads, completion marker, retained channel on failure/size cap |
| Transcript errors still followed by deletion | Await every transcript upload; freeze participants and check newest message; retain/recover on errors |
| Form race could create two tickets | Per-user creation lock plus persisted cooldown and single writer |
| Topic text alone trusted as a ticket | Encrypted registry plus app/guild/channel/owner-bound HMAC marker |
| Counters reset when messages aged out | Persisted attempted-call counts and global UTC daily limit |
| Customer-text substring used as account consent | Explicit persisted form booleans, both off by default |
| AI response could arrive after human takeover | Generation and configuration revision recheck immediately before sending |
| Admin privileges could give secret management access | Explicit owner ID check on every command and modal, one-use owner/channel-bound nonce |
| Raw API responses and exceptions logged | Log only safe error name/status; no response bodies or interaction payloads |
| Runtime changes would disappear on redeploy | AES-256-GCM state on required persistent disk, separate master key, atomic queued writes |
| Unrestricted URL/download behavior | Provider origin allowlist; Discord CDN-only attachment URLs, redirects denied, timeout/stream caps |
| Attachments were filenames only | Bounded text/log reads; signature-checked image payloads for opted-in compatible vision models |
| Knowledge claimed refresh but loaded once | Load per answer; owner notes apply immediately |
| Powerful database service-role credential | Reject service-role keys; optional integration requires a separately provisioned restricted role |
| Source assumed unverified product policies | Conservative knowledge notes pending owner approval |
| Command registration replaced every application command | Upsert only this bot's support commands |
| Provider changes could forward existing key elsewhere | Clear old key and disable AI before enabling a new provider |

17 local automated tests passed: encryption round-trip, tamper failure, writer exclusion, URL filtering, stream limits, setting validation, unauthorized admin rejection, secret form replay/binding, quota concurrency, pagination over 100 messages, private-log requirements and upload failure, closure data preservation, concurrent ticket forms, fresh knowledge, redaction, provider key isolation and in-flight takeover suppression.

Syntax checks passed for every source module. `npm audit --omit=dev` reported zero known advisories for the installed locked dependency tree. No real keys were used by tests. Original uploaded ZIP is untouched.

Remaining verification and operational limits are explicit in README and MIGRATION: Discord/AI live integration, database grants, disk ownership/persistence, container build, hard-crash lock recovery, attachment-link expiry, bounded AI memory and redaction limits. A host/master-key compromise can expose saved keys. Discord and the AI provider process opted-in content. Administrators can bypass Discord channel overwrites. None of those boundaries is removed by application encryption.
