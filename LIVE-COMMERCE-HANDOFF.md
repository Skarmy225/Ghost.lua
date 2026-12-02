# Small website follow-up: live merchant payment methods

Current integration (2026-12-02): the bot now reads the deployed public Supabase function `https://osavauxqnqfecpxahwgp.supabase.co/functions/v1/support-commerce` first, with the static site file below as a fallback. The deployed feed reports `source: manual` and Credit/debit card + PayPal. This is a merchant-confirmed list, not proof of an automatic Komerza API integration or a fresh processor check. Do not treat a newly generated timestamp as evidence that the underlying list was revalidated. Bot lookup does not send any private credential to this public feed.

For Claude working on the existing Lithium website/backend: the bot now fetches live public pricing cards from `https://lithium-exec.com/` and checkout configuration from `/komerza-config.js`. It reads Free/Starter/Pro/Lifetime cards instead of relying on its 6-hour knowledge index. Do not duplicate these prices in the bot.

The public pages do NOT expose merchant-enabled payment methods. The generic Komerza feature list does not prove which methods this store has enabled. Automated access to the checkout was blocked by the provider's security check; do not bypass it. Do not invent merchant-specific PayPal/card support.

Publish `https://lithium-exec.com/support-commerce.json` with this exact public schema:

```json
{
  "schema": 1,
  "updated_at": "<current ISO-8601 server timestamp>",
  "payment_methods": ["<actual enabled method name>"]
}
```

Use the store's documented read-only merchant API or existing backend checkout configuration as the authoritative source. Keep API credentials in backend secrets, never this JSON/browser/chat. Inspect existing integration first; do not guess an undocumented endpoint or provision paid services. Publish only public method names (max 20, each 1-60 characters); no account IDs, payment data, tokens, private URLs or processor credentials. The bot accepts letters/numbers/spaces and `()+.,/-` in method names, rejects malformed/stale/future-dated metadata, and treats missing metadata as UNKNOWN rather than no methods.

Refresh from the real source when it changes and at least daily; bot requires updated_at within 24 hours. Do not bump updated_at when provider refresh fails. An empty list, unavailable API, stale timestamp or unconfigured integration must never become a fabricated accepted-payment claim. Country/order-specific availability may still vary at checkout, so expose only generally enabled methods and keep the final checkout check authoritative. Plan pricing is independently read live from the existing site.

Owner has not approved any paid API/subscription. Ask only if access or cost approval is actually required. Test fresh, stale, unavailable and changed methods; provide actual deployed endpoint/revision and source evidence. No bot redeploy is needed after a valid endpoint becomes available: lookup is live per pricing/payment question.
