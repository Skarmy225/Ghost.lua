// Components V2 building blocks (plain Discord JSON, no builders needed).
import { config } from "./config.js";
import { readFileSync } from 'node:fs';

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
  const panel=JSON.parse(readFileSync(new URL('../assets/panel.json',import.meta.url),'utf8'));
  if(!config.aiEnabled)for(const component of panel.components[0].components){
    if(component.type!==10)continue;
    if(component.content.startsWith('##'))component.content='## 💬 Need help?\nOpen a private ticket to contact our support team.';
    else if(component.content.startsWith('**How it works**'))component.content='**How it works**\n`1` Pick your problem\n`2` Describe what happened\n`3` Our support team replies in your ticket';
    else if(component.content.startsWith('-#'))component.content='-# 🔒 Your ticket is visible to you, staff and server administrators.';
  }
  return panel;
}
export const supportPanelFiles=()=>[{name:'support-banner.png',data:readFileSync(new URL('../assets/support-banner.png',import.meta.url))}];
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
export const ticketUsesAi=t=>config.ticketAiEnabled!==false&&t.aiMode!==false;
export const ticketButtons = (aiOn, state={}) => row([
  ...(ticketUsesAi(state)?[{ label: "Request staff", id: "support:human", emoji: "🙋", disabled: !!(state.closing||state.staffNotified) }]:[]),
  ...(state.closeConfirmation&&!state.closing?[
    {label:'Are you sure?',id:`support:close-yes:${state.closeConfirmation.nonce}`,style:STYLE.DANGER},
    {label:'Cancel',id:'support:close-cancel'},
  ]:[{ label: "Close ticket", id: "support:close", style: STYLE.DANGER, emoji: "🔒", disabled: !!state.closing }]),
]);

export function ticketPanel(t) {
  const children=[text(`## Support ticket\nOpened by <@${t.owner}> ${ts(t.created||new Date())}`),sep(),text((t.initialText||'Support request')+(!ticketUsesAi(t)&&config.staffRole?`\n\nSupport team: <@&${config.staffRole}>`:'')),ticketButtons(t.ai,t)];
  if(t.staffNotified&&!t.silentHandoff&&ticketUsesAi(t))children.push(text(`Staff has been notified${config.staffRole?` · <@&${config.staffRole}>`:''}.`));
  if(t.panelError&&(t.panelErrorType!=='ai'||ticketUsesAi(t)))children.push(text(t.panelError));
  if(t.attachmentNotice&&ticketUsesAi(t))children.push(text(t.attachmentNotice));
  if(t.closeConfirmation&&!t.closing)children.push(text('Do you want to close the ticket?'));
  return v2(children);
}
