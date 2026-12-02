import {Routes} from '@discordjs/core';
const active=new Map();
export function stopChannelTyping(channel){active.get(channel)?.();}
export function stopAllTyping(){for(const stop of [...active.values()])stop();}
// Discord typing expires automatically; there is no stop-typing API.
export function startTyping(rest,channel,isCurrent=()=>true,{interval=8000}={}){
 stopChannelTyping(channel);
 const controller=new AbortController();
 let stopped=false,inFlight=false;
 const stop=()=>{stopped=true;clearInterval(timer);controller.abort();if(active.get(channel)===stop)active.delete(channel);};
 const pulse=async()=>{if(stopped)return;if(!isCurrent()){stop();return;}if(inFlight)return;inFlight=true;try{await rest.post(Routes.channelTyping(channel),{signal:controller.signal});}catch{}finally{inFlight=false;}};
 const timer=setInterval(pulse,interval);timer.unref?.();active.set(channel,stop);void pulse();return stop;
}
