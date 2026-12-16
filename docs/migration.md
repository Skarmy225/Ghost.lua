# Lithium migration checkpoint

Production still relies on Supabase and the old Discord login. Keep both active. The new database paths and key controls default to off.

## Rehearsal

Use a dedicated empty private PostgreSQL database with trusted TLS, restricted access and tested backups. Run the tools from a secure administration environment. Inject secrets through the secret store. Keep source database credentials out of the bot. Use a read-only source role that sees all required rows. Never put secrets in command arguments.

1. Supply LITHIUM_DATABASE_URL and optionally LITHIUM_DATABASE_CA. For the source supply LITHIUM_SOURCE_URL and optionally LITHIUM_SOURCE_CA. Use the Lithium project's direct database or session pooler address. Run `node tools/import-accounts.mjs` for preflight. It requires the expected public table inventory and one-to-one eligible Discord identities.
2. Run `node tools/import-postgres.mjs` with the original CONFIG_MASTER_KEY, DISCORD_APP_ID, DISCORD_GUILD_ID and SUPABASE_SERVICE_ROLE_KEY. Verify access to the private transcript bucket.
3. For an approved copy freeze source writes and run both commands with `--apply`. Each tool commits separately and refuses an occupied destination. Verify counts, table hashes, identity links, real transcript replay and attachment access on a private staging bot. A failed second import does not roll back the first import.
4. The 25 public tables land as private JSONB snapshots. Only the identity mapping, bot state and archive have runtime readers. Snapshots do not restore table constraints, SQL functions, website sessions, auth emails, uploaded file contents outside the archive, or edge services. Restore typed tables, constraints and services before cutover. Reconcile linked and unlinked purchases. Retire expired verification challenges.
5. Wire website login per discord-login.md. Test existing and new customers, account linking, role grants, autojoin, revocation, key delivery, redemption, billing retries, resets, verification, logs, status and support uploads. Confirm which Discord application handles every action. Use one role-sync writer.
6. Apply tools/license-revocation.sql only after migrating the primary license table and updating all checkout, delivery and unused-key views to exclude revoked rows. Enable LITHIUM_KEY_REVOCATION only when Discord and website use the same authoritative license records. Revocation affects unused keys only.
7. For cutover stop both writers, perform a fresh final copy into a clean destination and reconcile counts. If checks fail before writes resume, restore the original configuration. After new writes, reconcile deltas before reverting. Retain the old app and database until full acceptance and a tested restore.
