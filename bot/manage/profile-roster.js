'use strict';
// Use live, room-scoped roster responses only. Never substitute stale caches.
const id=v=>typeof v==='number'&&!Number.isSafeInteger(v)?'':/^[1-9]\d*$/.test(String(v??''))?String(v):'';
const memberId=m=>id(m?.userId??m?.id??m?.memberId??m?.user_id);
const error=code=>Object.assign(Error(code),{rosterCode:code});
function bodyOf(res,method){
 if(!res||!res.body)throw error(method+':no-response');
 for(const v of [res.status,res.body.status])if(v!=null&&Number(v)!==0)throw error(method+':status:'+(Number.isSafeInteger(Number(v))?Number(v):'unknown'));
 return res.body;
}
const listOf=b=>[b.m,b.members,b.memberList,b.memList].find(v=>Array.isArray(v)&&v.length)||[];
const useful=m=>memberId(m)&&((m.nickName??m.nickname??m.name??m.profileName)!=null);
function createProfileRoster(client,{now=Date.now}={}){
 const alternate=new Map(),pending=new Map();
 async function fetch(room){
  const r=id(room);if(!r)throw error('invalid-room');
  const c=client._carriage;if(!c||!client.connected)throw error('not-connected');
  if(pending.get(r)?.c===c)return pending.get(r).promise;
  const verify=()=>{if(client._carriage!==c||!client.connected)throw error('connection-changed');};
  const primary=async()=>{
   const b=bodyOf(await c.chatOnRoom({chatId:r,token:0,opt:0}),'CHATONROOM');verify();
   const rows=listOf(b);
   if(!rows.length||!rows.every(useful))throw error('CHATONROOM:missing-member-profiles');
   return rows;
  };
  const fallback=async()=>{
   const all=new Map(),seen=new Set();let token=0;
   for(let page=0;page<30;page++){
    verify();const b=bodyOf(await c.memList({chatId:r,token,excludeMe:false}),'MEMLIST');verify();
    const rows=listOf(b);
    for(const m of rows)if(memberId(m))all.set(memberId(m),m);
    for(const u of Array.isArray(b.memberIds)?b.memberIds:[]){const key=id(u);if(key&&!all.has(key))all.set(key,{id:key});}
    const next=String(b.nextToken??b.memberToken??b.token??0);
    if(!next||next==='0'){
     if(!all.size)throw error('MEMLIST:empty-roster');
     // Refuse incomplete snapshots instead of triggering false change alerts.
     if(![...all.values()].every(useful))throw error('MEMLIST:profiles-incomplete');
     return [...all.values()];
    }
    if(!/^[1-9]\d*$/.test(next)||seen.has(next)||next===String(token))throw error('MEMLIST:pagination-invalid');
    seen.add(next);token=next;
   }
   throw error('MEMLIST:pagination-limit');
  };
  const promise=(async()=>{
   let rows;
   const pref=alternate.get(r);
   if(pref?.c===c&&pref.until>now())rows=await fallback();
   else{
    try{rows=await primary();alternate.delete(r);}
    catch(e){
     if(/status:(?:-401|429)$/.test(e.rosterCode||''))throw e;
     verify();
     try{rows=await fallback();alternate.set(r,{c,until:now()+300000});while(alternate.size>512)alternate.delete(alternate.keys().next().value);}
     catch(f){throw error((e.rosterCode||'CHATONROOM:request-failed')+';'+(f.rosterCode||'MEMLIST:request-failed'));}
    }
   }
   verify();client._cacheMembers(r,rows);return rows;
  })().finally(()=>{if(pending.get(r)?.promise===promise)pending.delete(r);});
  pending.set(r,{c,promise});return promise;
 }
 return {fetch};
}
module.exports={createProfileRoster};
