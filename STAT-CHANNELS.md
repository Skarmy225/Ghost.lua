# Stat channels

Bot owners can open /admin → Functions → Stat channels. Use Setup or Stop tracking; /statchannel setup, list, and stop remain available. Setup replaces overrides on a selected existing, empty voice channel. Save Verified Role once in the panel. Setup reuses it for new or reconfigured channels; existing channels keep their own permissions. Then choose the metric and a one-line template such as Verified │ (0). The standalone 0 becomes the tracked value. Spacing outside the value is preserved (apart from leading and trailing whitespace); previously saved formats still render. Verified users can view but cannot connect or use the channel chat. Discord Administrator bypasses channel overrides. Stop leaves the display and permissions intact.

Member totals are approximate. Accurate per-role, people and bot counts require enabling Server Members Intent in the Discord application; the worker reads the member list via REST. Boosts and server-role totals do not require this privileged setting. No website or executor integration is part of these commands.

Settings are stored with the bot's encrypted state. The bot needs to manage the selected channel and its permission overwrites. Refresh runs each minute and spaces renames for a channel by at least six minutes. Test with both verified and unverified non-admin accounts before selecting any production display.

In the Functions panel, select up to 25 roles when using Members with a role. Anyone with at least one selected role is counted once. Existing single-role counters still work, and /statchannel setup accepts a single role.

The status display now mirrors the website?s live `/functions/v1/site-status` feed: working ? Operational, updating ? Limited service, down ? Unavailable. Notes are not copied into channel names.
