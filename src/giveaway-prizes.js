import {supportRequest} from './account.js';

const reference=/^[A-Za-z0-9_-]{16,80}$/;
const discord=/^\d{17,20}$/;
const key=/^LITH(?:-[A-HJ-NP-Z2-9]{5}){4}$/;
const plans=new Set(['starter','pro','lifetime']);

/** Called only after the giveaway module has checked the exact winning member. */
export async function issueGiveawayPrize(giveawayId,discordId,plan){
 if(typeof giveawayId!=='string'||typeof discordId!=='string'||!reference.test(giveawayId)||!discord.test(discordId)||!plans.has(plan))throw new Error('Invalid giveaway prize');
 const result=await supportRequest('rpc/issue_giveaway_prize',{method:'POST',body:JSON.stringify({p_giveaway:giveawayId,p_discord:discordId,p_plan:plan})});
 if(typeof result!=='string'||!key.test(result))throw new Error('Invalid giveaway prize response');
 return result;
}
