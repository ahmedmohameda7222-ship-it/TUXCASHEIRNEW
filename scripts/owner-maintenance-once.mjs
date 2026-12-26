import { createHmac, pbkdf2Sync, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
const expectedProject = 'awpdcsayuwbsruwvaosg.supabase.co';
const business = '00000000-0000-4000-8000-000000000001';
const secret = process.env.TUX_ADMIN_PIN_LOOKUP_SECRET?.trim();
const service = process.env.TUX_SUPABASE_SERVICE_ROLE_KEY?.trim();
const url = new URL(process.env.TUX_SUPABASE_URL ?? 'https://invalid.invalid');
const requested = JSON.parse(process.env.TUX_OWNER_MAINTENANCE_INPUT || 'null');
if (process.env.VERCEL_ENV !== 'preview' || process.env.VERCEL_GIT_COMMIT_REF !== 'maintenance/owner-bootstrap-20261226' || url.hostname !== expectedProject || url.protocol !== 'https:' || !secret || secret.length < 16 || !service || requested?.version !== 1 || !Array.isArray(requested.owners) || requested.owners.length !== 5) throw Error('maintenance_context_invalid');
const names = ['Ahmed (Development)', 'Karim', 'Omar', 'Hazem', 'Ahmed'];
const pins = requested.owners.map(row => row.pin);
if (requested.owners.some((row,i)=>row.name!==names[i] || typeof row.pin!=='string' || !/^\d{4,12}$/.test(row.pin)) || new Set(pins).size!==5) throw Error('maintenance_input_invalid');
const lookup = pin => createHmac('sha256', secret).update(`tux-admin-pin-v1:${pin}`).digest('hex');
const encode = pin => {const salt=randomBytes(16);return `pbkdf2-sha256$210000$${salt.toString('hex')}$${pbkdf2Sync(pin,salt,210000,32,'sha256').toString('hex')}`};
function matches(pin, value){try {const [prefix,it,s,d]=value.split('$'); if(prefix!=='pbkdf2-sha256'||!/^\d+$/.test(it)||!(/^[a-f0-9]{32}$/i.test(s))||!(/^[a-f0-9]{64}$/i.test(d))||Number(it)<100000||Number(it)>1000000)return false;return timingSafeEqual(pbkdf2Sync(pin,Buffer.from(s,'hex'),Number(it),32,'sha256'),Buffer.from(d,'hex'));}catch{return false;}}
async function request(path, options={}) {const res=await fetch(new URL(`/rest/v1/${path}`,url),{...options,headers:{apikey:service,authorization:`Bearer ${service}`,'content-type':'application/json',...options.headers}}); if(!res.ok) throw Error(`maintenance_database_http_${res.status}`);const body=await res.text();return body.trim()?JSON.parse(body):null;}
const select='id,business_id,display_name,role,active,pin_lookup_hash,pin_hash,credential_version,profile_version';
const rows=await request(`business_employees?business_id=eq.${business}&active=eq.true&role=eq.OWNER&select=${select}`);
const targetLookups=pins.map(lookup);
const workers=await request(`business_employees?business_id=eq.${business}&active=eq.true&role=neq.OWNER&pin_lookup_hash=in.(${targetLookups.join(',')})&select=id,display_name,pin_lookup_hash`);
const conflicts=new Set(workers.map(w=>targetLookups.indexOf(w.pin_lookup_hash)));
if(conflicts.has(0))throw Error('maintenance_primary_owner_collision');
if(workers.length) console.log('Skipped conflicting owner profiles: '+[...conflicts].map(i=>names[i]).join(', '));
const wanted=requested.owners.map((a,i)=>({...a,i})).filter(a=>!conflicts.has(a.i));
const verified=(r,a)=>r.display_name===a.name&&r.pin_lookup_hash===targetLookups[a.i]&&matches(a.pin,r.pin_hash);
const already=rows.filter(r=>wanted.some(a=>verified(r,a)));
const unmatched=rows.filter(r=>!already.includes(r));
const primaryOld=unmatched.length===1&&rows.length===1&&unmatched[0].display_name==='Ahmed'&&Number(unmatched[0].credential_version)===1?unmatched[0]:null;
if(unmatched.length&&!primaryOld)throw Error('maintenance_owner_state_changed');
const missing=wanted.filter(a=>!already.some(r=>verified(r,a)));
if(missing.length){
  const target=missing.map(a=>({id:a.i===0&&primaryOld?primaryOld.id:randomUUID(),business_id:business,display_name:a.name,role:'OWNER',active:true,pin_lookup_hash:targetLookups[a.i],pin_hash:encode(a.pin),credential_version:a.i===0&&primaryOld?Number(primaryOld.credential_version)+1:1,profile_version:a.i===0&&primaryOld?Number(primaryOld.profile_version)+1:1}));
  await request('business_employees?on_conflict=id',{method:'POST',headers:{prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(target)});
  if(primaryOld)await request(`admin_sessions?employee_id=eq.${primaryOld.id}&revoked_at=is.null`,{method:'PATCH',headers:{prefer:'return=minimal'},body:JSON.stringify({revoked_at:new Date().toISOString()})});
}
const after=await request(`business_employees?business_id=eq.${business}&active=eq.true&role=eq.OWNER&select=${select}`);
if(after.length!==wanted.length||!wanted.every(a=>after.some(r=>verified(r,a))))throw Error('maintenance_verification_failed');
mkdirSync('dist',{recursive:true});writeFileSync('dist/index.html','<!doctype html><title>Maintenance completed</title><p>Maintenance completed.</p>');
console.log(`Verified ${after.length} active owner credentials; no credential material logged.`);
