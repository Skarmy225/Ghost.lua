import {stageAudit,unstageAudit} from './audit-log.js';
import {randomBytes,createHash} from 'node:crypto';
import {Routes} from '@discordjs/core';
import {config} from './config.js';
import {store,isOwner} from './settings.js';
import {adminCard} from './admin-layout.js';
import {downloadAttachment,detectAttachmentMime} from './attachments.js';
import {channelPermissions} from './setup-ui.js';
import {safeLog,snowflake} from './security.js';

const forms=new Map();let queue=Promise.resolve();
const next=fn=>{const job=queue.then(fn);queue=job.catch(()=>{});return job;};
const state=()=>store.data.serverRules??{};
const digest=value=>createHash('sha256').update(value).digest('hex');
const text=content=>({type:10,content});
const divider=()=>({type:14,divider:true,spacing:1});
const button=(label,action,style=2,disabled=false)=>({type:2,style,label,custom_id:`rules:${action}`,...(disabled?{disabled:true}:{})});
const flatten=components=>(components??[]).flatMap(c=>[c.component,...(c.components??[])]).filter(Boolean);
function safeError(message){const error=new Error(message);error.publicMessage=message;return error;}
function literal(value){return value.replace(/([\\`*_{}\[\]()~>|])/g,'\\$1');}

export function parseRules(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length>16000||detectAttachmentMime(bytes)!=='text/plain')throw safeError('Upload a UTF-8 .txt or .md file, up to 16 KB.');
 const source=new TextDecoder('utf-8',{fatal:true}).decode(bytes).replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').trim();
 if(!source||/[\u200B\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(source))throw safeError('The file is empty or contains hidden direction/formatting characters.');
 const lines=source.split('\n'),blocks=[];let title='Server rules',current=[];
 const flush=()=>{if(current.length){blocks.push({kind:'rule',body:current.join('\n').trim()});current=[];}};
 if(/^#\s+/.test(lines[0]))title=lines.shift().replace(/^#\s+/,'').trim();
 else if(/^(?:lithium[\s·|/:-]*)?(?:server|community)?\s*rules\s*$/i.test(lines[0]))title=lines.shift().trim();
 if(title.length>80)throw safeError('Keep the rules title under 80 characters.');
 for(const raw of lines){
  const line=raw.trimEnd();
  if(/^\s*#{1,6}\s+/.test(line)){flush();blocks.push({kind:'heading',body:line.replace(/^\s*#{1,6}\s+/,'').trim()});}
  else if(/^\s{2,}[-*•]\s+/.test(line)&&current.length){current.push(line);}
  else if(/^\s*(?:\d{1,3}[.)]|[-*•])\s+/.test(line)){flush();current.push(line.replace(/^\s*(?:\d{1,3}[.)]|[-*•])\s+/,''));}
  else if(!line.trim()){flush();}
  else current.push(line);
 }flush();
 if(!blocks.some(b=>b.kind==='rule'))throw safeError('Add at least one rule below the title.');
 if(blocks.length>24)throw safeError('Use at most 24 rule paragraphs/headings in one panel. Combine short related lines.');
 const draft={source,title,blocks,hash:digest(source)};
 const card=rulesCard(draft);
 const length=card.components[0].components.reduce((sum,c)=>sum+(c.content?.length??0),0);
 if(length>3800)throw safeError('These rules are too long for one Discord panel. Shorten the file to roughly 3,200 characters; nothing has been cut or saved.');
 return draft;
}
export function rulesCard(draft){
 let number=0;
 const parts=[text('-# L I T H I U M  /  C O M M U N I T Y'),text(`## 📜 ${literal(draft.title)}\nPlease read before taking part in the server.`),divider()];
 for(const block of draft.blocks){
  if(block.kind==='heading'){parts.push(text(`### ${literal(block.body)}`));continue;}
  number++;
  const body=block.body;
  parts.push(text(`**${String(number).padStart(2,'0')}**  ${body}`));
 }
 parts.push(divider(),text('-# Need help understanding a rule? Open a support ticket.'));
 return {flags:32768,content:'',embeds:[],components:[{type:17,accent_color:config.brandColor,components:parts}],allowed_mentions:{parse:[]}};
}
export function rulesAdmin(notice=''){
 const saved=state(),draft=saved.draft;
 return adminCard({title:'Functions / Server rules',description:'Upload your wording. Lithium handles the layout: a branded heading, numbered rules, clear sections and generous spacing. Preview before publishing.',color:config.brandColor,fields:[
  {name:'Rules file',value:draft?`${literal(draft.filename||'Uploaded rules')} · ${draft.blocks.filter(b=>b.kind==='rule').length} rules\n${saved.published?.hash===draft.hash?'Published version':'Draft — not published'}`:'Not uploaded · accepts UTF-8 .txt, .md or .markdown'},
  {name:'Published panel',value:saved.published?`[Open rules](https://discord.com/channels/${config.guildId}/${saved.published.channel}/${saved.published.message})\nNew uploads stay drafts until you publish their preview.`:'Nothing published. Uploading and previewing never posts to the rules channel.'},
  ...(saved.pending?[{name:'Delivery check required',value:'The last publish response was interrupted. Publish will check the destination for that exact panel before doing anything else.'}]:[]),
  ...(notice?[{name:'Result',value:notice}]:[])
 ],components:[text('**Rules channel**\nSelect where the formatted panel belongs. Published rules are updated in place; remove the published panel before moving channels.'),
  {type:1,components:[{type:8,custom_id:'rules:channel',placeholder:'Rules channel',channel_types:[0,5],min_values:1,max_values:1,...(saved.channel?{default_values:[{id:saved.channel,type:'channel'}]}:{})}]},
  {type:1,components:[button('Upload rules','upload',1),button('Preview / publish','preview',3,!draft),...(saved.published?[button('Remove published panel','remove',4)]:[]),...(saved.pending?[button('Resolve delivery','resolve',4)]:[]),button('Back','back')]}]});
}
async function save(updated,audit){const old=store.data.serverRules,id=audit?stageAudit(store,{category:'admin',...audit,before:{source:old?.draft?.source??null,published:old?.published??null},after:{source:updated.draft?.source??null,published:updated.published??null}}):null;store.data.serverRules=updated;try{await store.save();}catch(e){store.data.serverRules=old;if(id)unstageAudit(store,id);throw e;}}
function session(i,action){
 for(const [key,value]of forms)if(value.expires<Date.now())forms.delete(key);
 while(forms.size>=50)forms.delete(forms.keys().next().value);
 const id=randomBytes(16).toString('hex');
 forms.set(id,{actor:i.member.user.id,guild:i.guild_id,channel:i.channel?.id??i.channel_id,message:i.message?.id,action,hash:state().draft?.hash,destination:state().channel,published:state().published?.message,pending:state().pending?.nonce,expires:Date.now()+300000});return id;
}
function take(i,id,action){
 const form=forms.get(id);
 if(!form||form.actor!==i.member.user.id||form.guild!==i.guild_id||form.channel!==(i.channel?.id??i.channel_id)||(i.message?.id&&form.message!==i.message.id)||form.expires<Date.now()||form.action!==action)throw safeError('This control expired. Open the rules preview or upload again.');
 forms.delete(id);return form;
}
async function destination(rest,id){
 if(!snowflake(id))throw safeError('Choose a rules channel first.');
 const channel=await rest.get(Routes.channel(id));
 if(channel.guild_id!==config.guildId||![0,5].includes(channel.type))throw safeError('Choose a text or announcement channel in this server.');
 const [roles,member]=await Promise.all([rest.get(Routes.guildRoles(config.guildId)),rest.get(Routes.guildMember(config.guildId,config.appId))]);
 const permissions=channelPermissions(roles,member,channel),required=1024n|2048n|65536n;
 if(permissions===null||(permissions&required)!==required)throw safeError('Lithium needs View Channel, Send Messages and Read Message History in the rules channel.');
 return channel;
}
export async function publishRules(rest,expected){
 let saved=structuredClone(state());
 if(!saved.draft||expected.hash!==saved.draft.hash||expected.destination!==saved.channel||expected.published!==saved.published?.message)throw safeError('The draft or channel changed. Review the current preview before publishing.');
 await destination(rest,saved.channel);
 if(saved.pending){
  const messages=await rest.get(Routes.channelMessages(saved.pending.channel),{query:new URLSearchParams({limit:'100'})});
  const found=messages.filter(m=>m.author?.id===config.appId&&String(m.nonce)===saved.pending.nonce);
  if(found.length!==1)throw safeError('Delivery is uncertain. No second panel was posted. Contact the bot owner to check the destination.');
  saved.published={channel:saved.pending.channel,message:found[0].id,hash:saved.pending.hash};delete saved.pending;await save(saved);
 }
 const body=rulesCard(saved.draft);
 if(saved.published){
  if(saved.published.channel!==saved.channel)throw safeError('Remove the existing published panel before changing its channel.');
  const existing=await rest.get(Routes.channelMessage(saved.channel,saved.published.message));
  if(existing.author?.id!==config.appId)throw safeError('The stored message is not owned by Lithium. Nothing was changed.');
  await rest.patch(Routes.channelMessage(saved.channel,saved.published.message),{body});
  saved.published.hash=saved.draft.hash;await save(saved,{action:'rules.published',actor:expected.actor});return;
 }
 const nonce='lr'+randomBytes(11).toString('hex');
 saved.pending={channel:saved.channel,hash:saved.draft.hash,nonce};await save(saved);
 let message;
 try{message=await rest.post(Routes.channelMessages(saved.channel),{body:{...body,nonce,enforce_nonce:true}});}catch(e){
  // A definite validation/access rejection did not create a message. Timeouts/5xx remain uncertain.
  if([400,401,403,404].includes(e.status)){const cleared={...saved};delete cleared.pending;await save(cleared);}
  throw e;
 }
 saved.published={channel:saved.channel,message:message.id,hash:saved.draft.hash};delete saved.pending;await save(saved,{action:'rules.published',actor:expected.actor});
}
export async function handleRules(rest,i){
 if(![3,5].includes(i.type)||!i.data?.custom_id?.startsWith('rules:'))return false;
 const callback=Routes.interactionCallback(i.id,i.token);
 const reply=content=>rest.post(callback,{body:{type:4,data:{content,flags:64,allowed_mentions:{parse:[]}}}});
 if(i.guild_id!==config.guildId||!isOwner(i.member?.user?.id)){await reply('Only the configured bot owner can manage server rules.');return true;}
 const [,action,id]=i.data.custom_id.split(':');
 if(action==='upload'&&i.type===3){
  const token=session(i,'upload');await rest.post(callback,{body:{type:9,data:{custom_id:`rules:upload-form:${token}`,title:'Upload server rules',components:[{type:18,label:'Rules file',description:'TXT or Markdown, UTF-8. About 3,200 characters fit in one panel. Wording stays yours.',component:{type:19,custom_id:'file',min_values:1,max_values:1,required:true,file_types:['.txt','.md','.markdown']}}]}}});return true;
 }
 if(action==='preview'&&i.type===3&&state().draft){
  const card=rulesCard(state().draft),token=session(i,'publish');
  card.components.push(text(`-# PREVIEW · Nothing is posted until you publish. Destination: ${state().channel?`<#${state().channel}>`:'not selected'}`),{type:1,components:[button(state().published?'Publish changes':'Publish rules',`publish:${token}`,3,!state().channel),button('Back to setup','back')]});
  await rest.post(callback,{body:{type:7,data:card}});return true;
 }
 if(action==='remove'&&i.type===3&&state().published){
  const token=session(i,'remove'),card=rulesAdmin('Remove the published message? Your uploaded rules draft will be kept.');
  card.components[0].components.at(-1).components=[button('Yes, remove panel',`remove-confirm:${token}`,4),button('Cancel','back')];
  await rest.post(callback,{body:{type:7,data:card}});return true;
 }
 if(action==='resolve'&&i.type===3&&state().pending){
  const token=session(i,'reset-delivery');
  await rest.post(callback,{body:{type:9,data:{custom_id:`rules:reset-delivery:${token}`,title:'Resolve interrupted publish',components:[{type:18,label:'Type NOT POSTED only after checking',description:'Check the rules channel first. If a panel exists, cancel and use Preview / publish to recover it.',component:{type:4,custom_id:'confirm',style:1,required:true,max_length:10}}]}}});return true;
 }
 await rest.post(callback,{body:{type:i.message?6:5,...(i.message?{}:{data:{flags:64}})}});let notice,form;
 try{await next(async()=>{
  if(action==='upload-form'&&i.type===5){
   form=take(i,id,'upload');
   const field=flatten(i.data.components).find(c=>c.custom_id==='file');
   if(field?.values?.length!==1)throw safeError('Choose one .txt or .md rules file.');
   const attachment=i.data.resolved?.attachments?.[field.values[0]];
   if(!/\.(?:txt|md|markdown)$/i.test(attachment?.filename??''))throw safeError('Upload a .txt, .md or .markdown file.');
   const draft=parseRules(await downloadAttachment(attachment,16000,{allowEphemeral:true}));
   if(form.hash!==state().draft?.hash)throw safeError('Another rules file was uploaded while this form was open. Open a new upload.');
   draft.filename=attachment.filename.slice(0,100);await save({...state(),draft},{action:'rules.uploaded',actor:i.member.user.id});notice='Rules styled and saved as a draft. Open Preview / publish to see the finished panel.';
  }else if(action==='channel'&&i.type===3){
   const selected=i.data.values?.[0];await destination(rest,selected);
   if((state().published&&selected!==state().published.channel)||state().pending)throw safeError('Remove the published panel, or resolve its pending delivery, before moving channels.');
   await save({...state(),channel:selected},{action:'rules.channel_changed',actor:i.member.user.id});notice='Rules channel saved. Nothing was posted.';
  }else if(action==='publish'&&i.type===3){form=take(i,id,'publish');await publishRules(rest,form);notice='Rules published. Future uploads can update this same message.';
  }else if(action==='reset-delivery'&&i.type===5){
   form=take(i,id,'reset-delivery');
   if(flatten(i.data.components).find(c=>c.custom_id==='confirm')?.value!=='NOT POSTED'||form.pending!==state().pending?.nonce)throw safeError('Confirmation did not match the interrupted publish. Nothing changed.');
   const saved={...state()};delete saved.pending;await save(saved);notice='Delivery reset after your channel check. Review the preview to publish again.';
  }else if(action==='remove-confirm'&&i.type===3){
   form=take(i,id,'remove');const saved=structuredClone(state());
   if(form.published!==saved.published?.message)throw safeError('The published panel changed. Open the action again.');
   const published=saved.published;
   try{const message=await rest.get(Routes.channelMessage(published.channel,published.message));if(message.author?.id!==config.appId)throw safeError('This message is not owned by Lithium.');await rest.delete(Routes.channelMessage(published.channel,published.message));}catch(e){if(e.status!==404)throw e;}
   delete saved.published;await save(saved,{action:'rules.removed',actor:i.member.user.id});notice='Published panel removed. Your draft is still saved.';
  }else if(action!=='back')throw safeError('Open Server rules from /admin again.');
 });}catch(e){safeLog('[server-rules]',e);notice=e.publicMessage??'Not completed. Check the file, channel permissions or storage connection. Your previous rules are kept.';}
 const body=rulesAdmin(notice);
 if(!i.message&&form?.message){await rest.patch(Routes.channelMessage(form.channel,form.message),{body});await rest.delete(Routes.webhookMessage(config.appId,i.token));}
 else await rest.patch(Routes.webhookMessage(config.appId,i.token),{body});
 return true;
}
export function stopRules(){return queue;}
