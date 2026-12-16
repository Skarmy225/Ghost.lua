# Discord website sign-in

Prepared for later integration. Importing the module starts no server. The bot, website, and production login flow are unchanged by this module alone.

## Deployment contract

Use one long-lived Node process behind the same HTTPS origin as the website. Forward only that host and the four paths below. Keep the original Origin and Sec-Fetch-Site headers, disable caching, disable cross-origin access, and rate-limit requests at the edge. Redact query strings, cookies, authorization headers and response bodies from logs, including proxy and monitoring logs. The callback query contains a short-lived authorization code.

Register the exact URL `https://<website-host>/auth/discord/callback` for the main Discord application. Set `DISCORD_OAUTH_CLIENT_SECRET` from that application's OAuth settings, separately from the bot token. Keep `DISCORD_LOGIN_ENABLED` unset until the frontend and identity import are ready. Only the exact value `true` enables handling.

Instantiate once when the server starts, supplying a configured pg Pool, the canonical website origin without a trailing slash, and the main application ID as a string.

```js
import {createDiscordLogin} from './src/discord-login.js';
const login = createDiscordLogin({pool, origin: process.env.WEBSITE_ORIGIN, appId: process.env.DISCORD_APP_ID});
// In the existing Node request listener, before any response or static fallback
if (await login(req, res)) return;
```

The async handler returns false for disabled or unrelated routes. The optional factory argument `env` defaults to process.env. No secrets belong in frontend configuration.

Provision and import the verified mapping separately. The handler needs only SELECT on `public.lithium_identities(discord_id text primary key, user_id uuid unique not null)`. Use a restricted database role, verified TLS for remote databases, a bounded pool with connectionTimeoutMillis at most 3000, and a server statement_timeout at most 3000 ms. No account is created, linked or changed by login. Missing or ambiguous links fail closed. Every authenticated session lookup checks the link again.

## Browser requests

| Method and path | Behavior |
| --- | --- |
| POST /auth/discord/start | Fetch with the header below. Navigate the top-level window to the returned JSON url. |
| GET /auth/discord/callback | Discord redirects here. A successful exchange sets the session cookie and returns a 303 to the website root. |
| GET /auth/session | Returns JSON with authenticated false, or authenticated true and the linked user_id and discord_id strings. |
| POST /auth/logout | Invalidates the supplied session and pending flow, clears both cookies and returns authenticated false. |

Both POSTs require the exact configured Origin and the custom header `X-Lithium-CSRF: 1`. Send no request body. For example, on a sign-in click run the following in a same-origin browser page.

```js
const result = await fetch('/auth/discord/start', {method:'POST', headers:{'X-Lithium-CSRF':'1'}});
if (result.ok) window.location.assign((await result.json()).url);
```

Use the session response only for display. Other protected server routes must separately authenticate their requests. Never accept browser-provided Discord IDs, user IDs, or a frontend authentication flag as proof of identity. This module does not authorize checkout, license changes, or account linking.

Errors return JSON with an error code. Invalid or replayed callbacks return 400, an unlinked Discord account returns 403 account_not_linked, and temporary capacity or dependency failures return 503. Start a fresh flow after a failed exchange.

## Limits and checks

The [Discord authorization code flow](https://docs.discord.com/developers/topics/oauth2) requests identify only. It uses S256 PKCE, a single-use state bound to an independent browser cookie, a fixed callback and issuer, and no caller-selected redirect. Discord tokens stay in the exchange request and are never saved. Both opaque cookies use the __Host- prefix, Secure, HttpOnly, SameSite=Lax and Path=/. See [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) for the custom header and origin checks.

Pending flows expire after five minutes and sessions after eight hours. Both live in process memory. A restart signs everyone out. Multiple replicas require shared storage with atomic flow consumption and revocation before scaling. Limits are 2000 flows, 10000 sessions and 32 concurrent callback or lookup operations. Discord requests reject redirects and have six-second timeouts and a 32 KiB response limit. Database lookups have a four-second caller deadline.

Run `node --test tests/discord-login.test.js` for mocked checks. Before cutover, test a real linked and unlinked account, cancellation, reload, logout, and link revocation in staging. No live Discord or PostgreSQL verification was performed here.
