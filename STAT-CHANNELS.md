# Stat channels

Bot owners can open /admin → Functions → Stat channels. Use Setup or Stop tracking; /statchannel setup, list, and stop remain available. Setup replaces overrides on a selected existing, empty voice channel. Choose the verified role, metric and a one-line template such as Verified │ (0). The standalone 0 becomes the tracked value. Spacing outside the value is preserved (apart from leading and trailing whitespace); previously saved formats still render. Verified users can view but cannot connect or use the channel chat. Discord Administrator bypasses channel overrides. Stop leaves the display and permissions intact.

Member totals are approximate. Accurate per-role, people and bot counts require enabling Server Members Intent in the Discord application and setting STAT_CHANNELS_MEMBER_LIST=true; the worker reads the member list via REST. Boosts and server-role totals do not require this privileged setting. No website or executor integration is part of these commands.

Settings are stored with the bot's encrypted state. The bot needs to manage the selected channel and its permission overwrites. Refresh runs each minute and spaces renames for a channel by at least six minutes. Test with both verified and unverified non-admin accounts before selecting any production display.
