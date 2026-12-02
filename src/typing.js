import {Routes} from '@discordjs/core';
// Discord typing expires automatically; there is no stop-typing API.
export function startTyping(rest,channel,isCurrent=()=>true,{interval=8000}={}){
 let stopped=false,inFlight=false;
 const stop=()=>{stopped=true;clearInterval(timer);};
 const pulse=async()=>{if(stopped)return;if(!isCurrent()){stop();return;}if(inFlight)return;inFlight=true;try{await rest.post(Routes.channelTyping(channel));}catch{}finally{inFlight=false;}};
 const timer=setInterval(pulse,interval);timer.unref?.();void pulse();return stop;
}
