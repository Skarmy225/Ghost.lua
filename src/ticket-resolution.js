export const RESOLUTION_QUESTION='Do you need any more assistance with anything?';
// The question asks whether MORE help is needed, so a bare "yes" must never close.
export function confirmsResolution(text){
 const value=String(text||'').normalize('NFKC').toLowerCase().trim().replace(/[.!?,;:]+/g,' ').replace(/\s+/g,' ').trim();
 if(!value||/\b(?:but|still|however|except|wait|another|not (?:fixed|resolved|working)|doesn['’]?t work|does not work|don['’]?t close|do not close)\b/.test(value))return false;
 return /^(?:no(?:pe)?|nah)(?: (?:thanks|thank you|that['’]?s all|thats all|all (?:good|fixed|sorted)|everything (?:is )?(?:fixed|resolved|settled)|i['’]?m good|im good|nothing else|i (?:don['’]?t|do not) need (?:any )?(?:more |further )?(?:help|assistance)|close (?:it|the ticket)|for now|now))*$/.test(value)
  || /^(?:(?:all|everything(?: is)?) (?:good|fixed|sorted|resolved|settled)|that['’]?s all|thats all|nothing else|i['’]?m good|im good|(?:you can )?close (?:it|the ticket))(?: (?:now|thanks|thank you))?$/.test(value);
}
