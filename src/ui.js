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
    text("# Need help?"),
    text("Open a private support ticket. Choose AI assistance or staff only in the form."),
    sep(),
    text("**Before you open one**\n-# Check your plan and HWID on the [dashboard](" + config.siteUrl + "/dashboard). Most key and PC questions are answered there."),
    row([
      { label: "Open ticket", id: "support:open", style: STYLE.PRIMARY, emoji: "🎫" },
      { label: "Dashboard", url: `${config.siteUrl}/dashboard`, emoji: "🌐" },
    ]),
    text("-# Visible to you, staff and server administrators. Consented AI content is sent to the configured provider."),
  ]);
}

// ---------------------------------------------------------------------------
// Ticket form
// ---------------------------------------------------------------------------
export const PROBLEMS = {
  app: { label: "App won't open or crashes", description: "Errors, freezes, antivirus" },
  key: { label: "Key or plan problem", description: "Redeem, expiry, HWID" },
  pay: { label: "Payment or checkout", description: "Paid but no key, refunds" },
  other: { label: "Something else", description: "Anything not listed" },
};

export function ticketModal() {
  return {
    custom_id: "support:form",
    title: "Open a support ticket",
    components: [
      {
        type: 18, label: "Problem type", description: "Pick the closest one",
        component: {
          type: 21, custom_id: "kind", required: true,
          options: Object.entries(PROBLEMS).map(([value, p]) => ({ value, ...p })),
        },
      },
      {
        type: 18, label: "Describe the problem", description: "What happened, and what you tried",
        component: {
          type: 4, custom_id: "details", style: 2, min_length: 10, max_length: 1500, required: true,
          placeholder: "It closes right after I open it…",
        },
      },
      {
        type: 18, label: "Screenshot or log file", description: "Optional, up to 3 files",
        component: { type: 19, custom_id: "files", min_values: 0, max_values: 3, required: false },
      },
      {
        type: 18, label: "Allow AI assistance",
        description: "Optional: sends ticket text/logs and supported images to our AI provider. Otherwise staff only.",
        component: { type: 23, custom_id: "consent", default: false },
      },
      ...(config.supabaseUrl && config.supabaseKey ? [{
        type: 18, label: "Share my plan and PC status",
        description: "Optional: share your plan and PC status with support and the AI provider",
        component: { type: 23, custom_id: "share", default: false },
      }] : []),
    ],
  };
}

/** Reads a field from a submitted modal (works for Label-wrapped and old Action Row forms). */
export function field(data, customId) {
  for (const top of data?.components ?? []) {
    const inner = top.component ?? top.components?.[0];
    if (inner?.custom_id === customId) return inner;
  }
  return null;
}

/** "Talk to a human" greys out once a person has taken over. */
export const ticketButtons = (aiOn) => row([
  { label: "Talk to a human", id: "support:human", emoji: "🙋", disabled: !aiOn },
  { label: "Close ticket", id: "support:close", style: STYLE.DANGER, emoji: "🔒" },
]);
