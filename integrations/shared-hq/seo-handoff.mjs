// HQ -> SEO onboarding handoff. Intended for the Access-protected manager only.
 // HQ_DB is read-only by contract; SEO DB writes are limited to the client link.
 // Never call this from the public onboarding worker. Existing invitation/draft flow stays unchanged.
const fail=(message,status=400)=>Object.assign(new Error(message),{status});
const str=v=>typeof v==='string'?v.trim():'';
const clean=(v,max=350)=>str(v).slice(0,max);
const validId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(v);
export function normalizeWebsite(value){
 let u;try{u=new URL(str(value))}catch{throw fail('Enter a valid public website URL in HQ.')}
 if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.port||!u.hostname.includes('.')||/^(?:\d+\.){3}\d+$/.test(u.hostname)||/\.(local|internal|test|localhost)$/.test(u.hostname)||u.search||u.hash)throw fail('Enter the canonical public website URL without login details or parameters.');
 return u.origin+(u.pathname.replace(/\/+$/,'')||'/');
}
export function websiteKey(value){const u=new URL(normalizeWebsite(value));return u.hostname.toLowerCase().replace(/^www\./,'')+u.pathname.replace(/\/+$/,'')}
export function validateEngagement(job,client,quote){
 if(!job||!client||job.clientId!==client.id||client.archivedAt)throw fail('Select an active client and its SEO job.',404);
 if(job.category!=='SEO Foundations')throw fail('Only a dedicated SEO Foundations job can start onboarding.');
 if(!['booked','in progress'].includes(str(job.status).toLowerCase()))throw fail('Book the agreed SEO job before starting onboarding.');
 if(!quote||quote.clientId!==client.id||quote.category!=='SEO Foundations'||str(quote.status).toLowerCase()!=='accepted')throw fail('An accepted SEO Foundations quotation is required.');
 if(!validId(job.id)||!validId(client.id)||!validId(quote.id))throw fail('Invalid HQ reference.');
 const name=clean(client.name,160),contact=clean(client.contact,150)||'Manager',email=clean(client.email,180).toLowerCase();
 if(!name||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||/[<>;,]/.test(email))throw fail('Complete the client name and valid email in HQ.');
 return {name,website:normalizeWebsite(client.website),contact,email,phone:clean(client.phone,60),address:clean(client.address,300),hqClientId:client.id,hqJobId:job.id,hqQuoteId:quote.id,package:'SEO Foundations',status:'onboarding',siteAccess:'not_requested',onboardingStatus:'not_started'};
}
async function get(db,collection,id){
 if(!validId(id))throw fail('Invalid HQ reference.');
 const row=await db.prepare('SELECT data FROM hq_records WHERE collection=? AND id=? AND data IS NOT NULL').bind(collection,id).first();
 try{const obj=JSON.parse(row?.data||'null');return obj?.id===id?obj:null}catch{return null}
}
export async function previewEngagement(hq,ids){
 if(!hq)throw fail('HQ connection is not configured.',503);
 const job=await get(hq,'jobs',ids.jobId);
 if(!job)throw fail('SEO job not found.',404);
 const [client,quote]=await Promise.all([get(hq,'clients',job.clientId),get(hq,'quotes',ids.quoteId)]);
 return validateEngagement(job,client,quote);
}
export function matchExisting(projects,data){
 const links=projects.filter(p=>p.data.hqClientId===data.hqClientId);
 if(links.length>1)throw fail('Duplicate HQ links require reconciliation.',409);
 if(links.length===1){
  if(links[0].data.status==='archived'||links[0].data.status==='pilot')throw fail('Existing protected project requires manual reconciliation.',409);
  if(links[0].data.hqJobId!==data.hqJobId||links[0].data.hqQuoteId!==data.hqQuoteId)throw fail('Existing engagement requires manual review before linking a new job.',409);
  if(websiteKey(links[0].data.website)!==websiteKey(data.website))throw fail('HQ website has changed; review the existing project first.',409);
  return {existing:links[0].id};
 }
 const candidates=projects.filter(p=>{try{return websiteKey(p.data.website)===websiteKey(data.website)}catch{return false}});
 if(candidates.length)throw fail('A project for this website already exists. Reconcile it manually; no duplicate created.',409);
 return {existing:null};
}
export async function stableProjectId(clientId){
 const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode('chipin-seo-hq/v1:'+clientId)));
 bytes[6]=(bytes[6]&15)|128;bytes[8]=(bytes[8]&63)|128;
 const h=Array.from(bytes.slice(0,16),b=>b.toString(16).padStart(2,'0')).join('');
 return h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
}
export async function linkEngagement(env,ids,{ownerAuthorized=false,releaseEnabled=false}={}){
 if(!ownerAuthorized)throw fail('Owner authorisation is required.',403);
 if(!releaseEnabled)throw fail('SEO pilot release has not been approved.',409);
 const data=await previewEngagement(env.HQ_DB,ids);
 const read=await env.DB.prepare('SELECT id,data FROM clients LIMIT 301').all();
 if(read.results.length>300)throw fail('Project list requires reconciliation before linking.',409);
 const projects=read.results.map(r=>({id:r.id,data:JSON.parse(r.data)}));
 const match=matchExisting(projects,data);
 if(match.existing)return {id:match.existing,created:false};
 // Deterministic primary key + unique partial index prevent simultaneous duplicates.
 // Migration must be reviewed and applied before enabling this route.
 const id=await stableProjectId(data.hqClientId),now=new Date().toISOString();
 const inserted=await env.DB.prepare('INSERT INTO clients(id,created_at,updated_at,data) VALUES(?,?,?,?) ON CONFLICT(id) DO NOTHING').bind(id,now,now,JSON.stringify(data)).run();
 const row=await env.DB.prepare('SELECT data FROM clients WHERE id=?').bind(id).first();
 const stored=JSON.parse(row?.data||'null');
 if(stored?.hqClientId!==data.hqClientId||stored?.hqJobId!==data.hqJobId||stored?.hqQuoteId!==data.hqQuoteId)throw fail('Existing project requires manual reconciliation.',409);
 return {id,created:inserted.meta?.changes===1};
}
