// Components V2 building blocks (plain Discord JSON, no builders needed).
import { config } from "./config.js";

export const FLAGS = { EPHEMERAL: 1 << 6, V2: 1 << 15 };
export const STYLE = { PRIMARY: 1, SECONDARY: 2, SUCCESS: 3, DANGER: 4, LINK: 5 };
export const GREY = 0x4e5058;
export const BLURPLE = 0x5865f2;

export const text = (content) => ({ type: 10, content });
export const sep = (divider = true, spacing = 1) => ({ type: 14, divider, spacing });

/** { label, id | url, style?, emoji?, disabled? } */
export function button(b) {
  const out = { type: 2, label: b.label, disabled: !!b.disabled };
  if (b.emoji) out.emoji = { name: b.emoji };
  return b.url ? { ...out, style: STYLE.LINK, url: b.url } : { ...out, style: b.style ?? STYLE.SECONDARY, custom_id: b.id };
}
export const row = (list) => ({ type: 1, components: list.map(button) });
export const card = (children, accent = config.brandColor) => ({ type: 17, accent_color: accent, components: children });

/** A V2 message body. */
export const v2 = (children, accent, extra = {}) => ({ flags: FLAGS.V2, components: [card(children, accent)], ...extra });
/** A private (only-you) V2 message body. */
export const v2Private = (children, accent) => ({ flags: FLAGS.V2 | FLAGS.EPHEMERAL, components: [card(children, accent)] });
export const notice = (title, body, extra = []) => [text(`### ${title}\n${body}`), ...extra];

export const ts = (date, style = "R") => `<t:${Math.floor(new Date(date).getTime() / 1000)}:${style}>`;
export const fmtDate = (iso) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

/** Collects every Text Display string inside a message's components. */
export function textsOf(components = []) {
  const out = [];
  for (const c of components) {
    if (c?.type === 10 && typeof c.content === "string") out.push(c.content);
    if (Array.isArray(c?.components)) out.push(...textsOf(c.components));
  }
  return out;
}

// ---------------------------------------------------------------------------
// The panel people open tickets from
// ---------------------------------------------------------------------------
export function supportPanel() {
  return v2([
    text('# Need help?'),
    text('Open a private AI support ticket, then describe your issue in the channel.'),
    sep(),
    row([{label:'Open AI ticket',id:'support:open',style:STYLE.PRIMARY},
      ...(config.siteUrl ? [{label:'Website',url:config.siteUrl}] : [])]),
    text('Ticket text and supported attachments are sent to DeepSeek for AI assistance. Visible to you, staff and server administrators. You can request a human in the ticket.'),
  ]);
}

/** Human help stays available, including when no AI key is configured. */
export const ticketButtons = (aiOn) => row([
  { label: "Talk to a human", id: "support:human", emoji: "🙋", disabled: false },
  { label: "Close ticket", id: "support:close", style: STYLE.DANGER, emoji: "🔒" },
]);
