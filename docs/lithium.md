# Lithium quick guide

## Members

Open a support ticket for any question. Include the exact error and a screenshot if useful. Keep passwords, payment details and login codes out of tickets. Request staff when you want a person. Closing a ticket saves a private transcript.

In the account panel choose Link to sign in, Purchase to see plans, Redeem to activate a key or Stats to check your plan. Reset asks for confirmation before unlinking a PC. Keep giveaway keys private.

Use `/community suggest` to submit a public idea once suggestions are enabled. Vote with For or Against. Staff can accept or decline ideas.

## Staff

- Run `/member` inside a ticket to see the customer's private summary. Elsewhere select the user. An unavailable field means the lookup failed. Check the original transcript before acting on an AI flag.
- Use `/community moderate` to review and confirm a warning, timeout, kick or ban. Enter minutes for a timeout.
- For a failed closure, retry Close ticket → Are you sure? Lithium keeps the channel open if it cannot save history. If a staff notice is missing, ask an owner to check pending transcripts.

## Owners

- Set a private channel in `/admin → Bot → Global setup → Destinations → Transcript channel`. Deny View Channel to everyone and grant the configured support role and Lithium access. Remove extra reader overrides or choose a separate private channel. Check `Functions → Ticket support → Transcripts → Pending transcripts` while waiting.
- Use `Functions → Website updates → Test message` from a private admin channel. The preview is visible to that channel. Automatic updates use the selected feed destination.
- Use `Functions → Community` to pick a suggestions channel and configure AutoMod. Review exclusions, scam domains and private alerts before enabling. Verify Discord permissions before testing moderation.
- Use `/statchannel list` to check displays. To replace a deleted display, create an empty voice channel and use `/statchannel setup`. This replaces its overwrites.
- If a giveaway preview was deleted, check drafts. Deleting a live post does not cancel the draw. Use the giveaway management controls to cancel.
