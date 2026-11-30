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
    row([{label:'Open ticket',id:'support:open',style:STYLE.PRIMARY}]),
    text('Opening a ticket contacts our support team directly. Please use tickets only for product or account problems. AI helps first; you can ask for a person at any time.'),
    text('-# Ticket messages are processed by DeepSeek for AI support and visible to staff.'),
  ]);
}
export const PROBLEMS={
  app:{label:'App or launch problem'},
  key:{label:'Key or account problem'},
  pay:{label:'Payment problem'},
  other:{label:'Other'},
};
export function ticketModal(){return {custom_id:'support:form',title:'Open a ticket',components:[
  {type:18,label:'Issue type',component:{type:3,custom_id:'kind',min_values:1,max_values:1,options:Object.entries(PROBLEMS).map(([value,p])=>({value,label:p.label}))}},
  {type:18,label:'What is happening?',description:'Optional for a listed issue. For Other, briefly describe the problem.',component:{type:4,custom_id:'details',style:2,required:false,max_length:1500,placeholder:'Tell us what went wrong, if you know.'}},
]};}
export function field(data,name){return data?.components?.flatMap(c=>[c.component,...(c.components||[])]).find(c=>c?.custom_id===name);}

/** Human help stays available, including when no AI key is configured. */
export const ticketButtons = (aiOn) => row([
  { label: "Talk to a human", id: "support:human", emoji: "🙋", disabled: false },
  { label: "Close ticket", id: "support:close", style: STYLE.DANGER, emoji: "🔒" },
]);
