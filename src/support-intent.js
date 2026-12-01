// Only clear off-topic turns count. Repeated questions, confusion and missing facts don't.
export function recordSupportIntent(ticket,turn,intent){
 if(!['support','off_topic','explicit_no_support'].includes(intent))throw new Error('Invalid support intent');
 if(!turn||ticket.intentTurn===turn)return {handoff:false,repeated:true,count:ticket.offTopicTurns||0};
 ticket.intentTurn=turn;
 ticket.offTopicTurns=intent==='support'?0:(ticket.offTopicTurns||0)+1;
 return {handoff:intent==='explicit_no_support'||ticket.offTopicTurns>=3,count:ticket.offTopicTurns};
}
