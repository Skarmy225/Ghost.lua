import {createHash,randomBytes} from 'node:crypto';

export const verificationDefaults=Object.freeze({enabled:false,role:'',antiVpn:true,antiProxy:true,antiTor:true,antiHosting:true,antiAlt:true,minAccountAge:true});
export const securityChecks=Object.freeze({antiVpn:'VPN blocking',antiProxy:'Proxy blocking',antiTor:'Tor blocking',antiHosting:'Datacentre blocking',antiAlt:'Network / linked-account checks',minAccountAge:'Discord account age (7 days)'});
export const policyHash=p=>createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.keys(verificationDefaults).map(k=>[k,p[k]])))).digest('hex');
export const makeChallenge=()=>{const token=randomBytes(32).toString('base64url');return {token,hash:createHash('sha256').update(token).digest('hex')};};
const snowflake=id=>typeof id==='string'&&/^\d{17,20}$/.test(id);
// Reject powerful roles even if Discord would allow this bot to grant them.
const dangerous=2n|4n|8n|16n|32n|128n|256n|8192n|131072n|4194304n|8388608n|16777216n|134217728n|268435456n|536870912n|1099511627776n;
export function validateVerifiedRole(roles,bot,roleId,guild){
 const role=roles.find(r=>r.id===roleId);const own=roles.filter(r=>bot.roles?.includes(r.id));
 const higher=own.some(r=>r.position>role?.position||(r.position===role?.position&&BigInt(r.id)<BigInt(role.id)));
 const permissions=own.reduce((p,r)=>p|BigInt(r.permissions||0),BigInt(roles.find(r=>r.id===guild)?.permissions||0));
 if(!role||role.id===guild||role.managed||(BigInt(role.permissions||0)&dangerous)||!higher||!(permissions&(8n|268435456n)))throw new Error('Choose a normal non-staff role below Lithium. Lithium needs Manage Roles.');
 return role;
}
export function validateApproval(job,policy,guild,now=Date.now()){
 if(!policy.enabled||!job||!/^[-a-zA-Z0-9_]{16,80}$/.test(job.id)||job.guild_id!==guild||job.role_id!==policy.role||!snowflake(job.discord_id)||job.policy_hash!==policyHash(policy)||job.status!=='approved')return false;
 const expires=Date.parse(job.expires_at),created=Date.parse(job.created_at);
 if(!Number.isFinite(expires)||!Number.isFinite(created)||expires<=now||expires>now+600000||created>now+30000||created<now-600000)return false;
 const e=job.evidence;
 if(!e||e.linked_discord_id!==job.discord_id||e.linked_account_verified!==true||e.single_use_claimed!==true||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(e.account_id||''))return false;
 for(const [toggle,field]of Object.entries({antiVpn:'vpn',antiProxy:'proxy',antiTor:'tor',antiHosting:'hosting'}))if(policy[toggle]&&e[field]!==false)return false;
 if(policy.antiAlt&&(e.account_conflict!==false||e.network_conflict!==false||e.network_observed!==true))return false;
 if(policy.minAccountAge){const born=Number((BigInt(job.discord_id)>>22n)+1420070400000n);if(now-born<7*86400000)return false;}
 return true;
}
