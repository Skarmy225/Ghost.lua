// Keep navigation, selectors and their permanent labels in the same card.
export function adminCard({title,description,color=0x5865f2,fields=[],components=[]}){
 return {flags:32768,content:'',embeds:[],components:[{type:17,accent_color:color,components:[
  {type:10,content:`## ${title}\n${description||''}`},
  ...fields.map(f=>({type:10,content:`**${f.name}**\n${f.value}`})),
  ...components,
 ]}],allowed_mentions:{parse:[]}};
}
