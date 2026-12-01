'use strict';
const {canConfigure}=require('./owner-permission');
const fs=require('node:fs'),path=require('node:path');
const {format,fold}=require('../core'),{validLink}=require('../utility/open-profile-link');
const id=v=>typeof v==='number'&&!Number.isSafeInteger(v)?'':/^[1-9]\d*$/.test(String(v??''))?String(v):'';
const clean=v=>[...String(v??'').replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g,' ').trim()].slice(0,80).join('');
function readMember(m){
 const user=id(m?.userId??m?.id??m?.memberId??m?.user_id);
 if(!user)return null;
 const rawType=m.ptp??m.profileType,profileType=rawType!=null&&String(rawType).trim()&&Number.isInteger(Number(rawType))?Number(rawType):null;
 const rawLink=m.pli??m.profileLinkId;
 const profileId=[1,2,4].includes(profileType)?'':rawLink!=null?id(rawLink):null;
 return {id:user,name:clean(m.nickName??m.nickname??m.name??m.profileName),profileType,profileId};
}

/** Fresh, room-scoped roster. Never treat a failed page as a complete snapshot. */
async function fetchProfileRoster(client,room,{delay=ms=>new Promise(resolve=>setTimeout(resolve,ms)),requestSpacingMs=250,allowFallback=true}={}){
 const carriage=client._carriage;
 const check=()=>{if(!carriage||client._carriage!==carriage||client.connected===false)throw Error('profile roster disconnected');};
 function bodyOf(res,method){
  check();
  if(!res||!res.body)throw Error(method+' missing body');
  for(const status of [res.status,res.body.status])if(status!=null&&Number(status)!==0)throw Error(method+' status '+(Number.isFinite(Number(status))?Number(status):'unknown'));
  return res.body;
 }
 const memberList=b=>[b.members,b.memberList,b.memList,b.m].find(Array.isArray);
 const members=new Map(),ids=new Set();
 function add(m){
  const v=readMember(m);if(!v)return;
  ids.add(v.id);members.set(v.id,{...members.get(v.id),...m});
 }
 let token=0,completed=false,hadList=false;
 const visited=new Set();
 try{
  for(let page=0;page<40;page++){
   check();
   const body=bodyOf(await carriage.memList({chatId:room,token,excludeMe:false}),'MEMLIST');
   const list=memberList(body),rawIds=Array.isArray(body.memberIds)?body.memberIds:[];
   if(!list&&!Array.isArray(body.memberIds))throw Error('MEMLIST roster missing');
   hadList=true;
   for(const m of list||[])add(m);
   for(const value of rawIds){const u=id(value);if(u)ids.add(u);}
   const next=String(body.nextToken??body.token??body.memberToken??0);
   if(next==='0'||next===''){if(body.hasMore===true)throw Error('MEMLIST missing continuation');completed=true;break;}
   if(!id(next)||visited.has(next))throw Error('MEMLIST repeated or invalid continuation');
   visited.add(next);token=next;await delay(requestSpacingMs);
  }
  if(!completed||!ids.size)throw Error('MEMLIST incomplete or empty');
 }catch(error){
  check();
  // Only use the old single response if pagination did not start; never
  // substitute a possibly truncated snapshot after a later page failed.
  if(!allowFallback||hadList&&ids.size)throw error;
  const body=bodyOf(await carriage.chatOnRoom({chatId:room,token:0,opt:0}),'CHATONROOM');
  const list=memberList(body);
  if(!Array.isArray(list)||!list.length||body.hasMore===true||String(body.nextToken??body.memberToken??body.token??0)!=='0')throw Error('CHATONROOM roster unavailable or incomplete');
  for(const m of list)add(m);
 }
 const missing=[...ids].filter(u=>{const m=readMember(members.get(u));return !m||!m.name||m.profileType===null||m.profileId===null;});
 for(let i=0;i<missing.length;i+=100){
  check();const batch=missing.slice(i,i+100),wanted=new Set(batch);
  const body=bodyOf(await carriage.member(room,batch),'MEMBER');
  const list=memberList(body);
  if(!Array.isArray(list))throw Error('MEMBER profiles missing');
  for(const m of list){const u=readMember(m)?.id;if(wanted.has(u))add(m);}
  if(i+100<missing.length)await delay(requestSpacingMs);
 }
 check();
 const result=[...members.values()];
 if(!result.length||!result.some(m=>readMember(m)?.name))throw Error('profile roster has no usable names');
 // Only a complete roster may replace the watch baseline.
 if(result.length!==ids.size)throw Error('profile roster incomplete');
 client._cacheMembers?.(room,result);
 return result;
}

function createProfileWatch({dir,botId=()=>'',allowedRooms=null,isEnabled=()=>true,ready=()=>true,listRooms,fetchRoster,lookupLinks=async()=>new Map(),onProfileObserved=()=>{},send,audit,onPersist=()=>{},now=Date.now,logger=console,intervalMs=3000,roomIntervalMs=3000,largeRoomIntervalMs=10000,failureIntervalMs=3000,maxRoomsPerTick=Infinity,resumeDelayMs=0}={}){
 const file=dir?path.join(dir,'profile-watch-settings.json'):null,settings=new Map(),baseline=new Map(),due=new Map(),versions=new Map();
 let busy=false,timer=null,joined=null,roomsAt=0,generation=0,baselineBot='',pausedAt=null,resumeAt=0;
 if(file){fs.mkdirSync(dir,{recursive:true,mode:0o700});try{const data=JSON.parse(fs.readFileSync(file,'utf8'));for(const [r,s] of Object.entries(data))if(id(r)&&(s?.nick===true||s?.profile===true))settings.set(r,{nick:s.nick===true,profile:s.profile===true});}catch(e){if(e.code!=='ENOENT')throw e;}}
 const get=r=>settings.get(r)||{nick:false,profile:false};
 function set(r,kind,on){
  const next=new Map(settings),s=kind==='all'?{nick:on,profile:on}:{...get(r),[kind]:on};
  if(s.nick||s.profile)next.set(r,s);else next.delete(r);
  if(file){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(Object.fromEntries(next)),{mode:0o600});fs.renameSync(tmp,file);onPersist('profile-watch-settings.json');}
  settings.clear();for(const [key,val] of next)settings.set(key,val);
  versions.set(r,(versions.get(r)||0)+1);baseline.delete(r);due.delete(r);joined=null;
 }
 function register(core){
  for(const [name,kind,label] of [['닉변감지','nick','닉네임 변경 감지'],['프로필감지','profile','프로필 변경 감지']])core.register({name,section:'OWNER',description:label+' (on/off)',execute:e=>{
   if(!canConfigure(e,botId))return format('ADMIN','방장, 부방장 및 봇 계정만 오픈채팅방에서 설정할 수 있습니다.');
   const value=e.args[0]?.toLowerCase(),state=get(e.roomId)[kind]?'ON':'OFF';
   if(e.args.length!==1||!['on','off'].includes(value))return format('ADMIN','사용법 : -'+name+' on/off\n현재 상태 : '+state);
   if(get(e.roomId)[kind]!== (value==='on'))set(e.roomId,kind,value==='on');
   audit?.record({roomId:e.roomId,actorId:e.userId,actorName:e.msg?.sender?.name,targetName:'현재 채팅방',command:'!'+name+' '+value,result:label+' '+value.toUpperCase()});
   return format('ADMIN',label+' : '+value.toUpperCase());
  }});
  core.register({name:'감지설정',section:'MANAGEMENT',description:'닉네임·프로필 감지 설정 확인',execute:e=>format('ADMIN','닉네임 변경 감지 : '+(get(e.roomId).nick?'ON':'OFF')+'\n프로필 변경 감지 : '+(get(e.roomId).profile?'ON':'OFF'))});
 }
 function reset(){generation++;baseline.clear();due.clear();joined=null;roomsAt=0;baselineBot='';pausedAt=null;resumeAt=0;}
 function pause(){generation++;if(!resumeDelayMs)due.clear();joined=null;roomsAt=0;pausedAt??=now();resumeAt=now()+resumeDelayMs;}
 async function tick(){
  if(busy||!ready()||now()<resumeAt||![...settings.keys()].some(isEnabled))return;busy=true;
  const gen=generation;
  try{
   const currentBot=id(botId());if(baselineBot&&baselineBot!==currentBot||pausedAt!==null&&now()-pausedAt>300000)baseline.clear();baselineBot=currentBot;pausedAt=null;
   const at=now();
   if(!joined||at-roomsAt>=3000){
    const list=await listRooms();if(gen!==generation||!ready())return;
    if(!Array.isArray(list))throw Error('invalid rooms');
    joined=new Set(list.map(id).filter(Boolean));roomsAt=at;
    for(const r of baseline.keys())if(!joined.has(r))baseline.delete(r);
   }
   const rooms=[...settings.keys()].filter(r=>joined.has(r)&&isEnabled(r)&&(!allowedRooms||allowedRooms.has(r)));
   if(!rooms.length)return;
   let scans=0;
   for(const room of rooms.sort((a,b)=>(due.get(a)||0)-(due.get(b)||0))){
   if(scans>=maxRoomsPerTick)break;
   if(gen!==generation||!ready())break;
   if(!isEnabled(room)||!settings.has(room)||now()<(due.get(room)||0))continue;
   const ver=versions.get(room)||0,enabled=()=>gen===generation&&ready()&&isEnabled(room)&&ver===(versions.get(room)||0)&&settings.has(room);
   due.set(room,now()+roomIntervalMs);scans++;
   try{
    const raw=await fetchRoster(room);
    if(!enabled())continue;
    if(!Array.isArray(raw)||!raw.length)throw Error('invalid roster');
    const latest=new Map();
    for(const item of raw){const m=readMember(item);if(m&&m.id!==id(botId()))latest.set(m.id,m);}
    if(!latest.size){baseline.delete(room);continue;}
    const prev=baseline.get(room),s=get(room),notices=[],profileChanges=[];
    if(prev)for(const [u,m] of latest){
     const old=prev.get(u);if(!old)continue;
     const name=m.name||old.name||'이름 확인 불가';
     const renamed=s.nick&&old.name&&m.name&&old.name!==m.name;
     const types=old.profileType!==null&&m.profileType!==null&&old.profileType!==m.profileType;
     const links=old.profileId!==null&&m.profileId!==null&&old.profileId!==m.profileId;
     if(s.profile&&(types||links))profileChanges.push({old:{...old},current:{...m,name},types,links,renamed});
     else if(renamed)notices.push({title:'닉네임 변경',body:old.name+' → '+m.name});
     // Missing fields are not evidence of a change.
     if(!m.name)m.name=old.name;
     for(const key of ['profileType','profileId'])if(m[key]===null)m[key]=old[key];
    }
    baseline.set(room,latest);
    // Large room scans are paced by completion, not the start time.
    due.set(room,now()+Math.max(roomIntervalMs,latest.size>=1000?largeRoomIntervalMs:0));
    // Resolve only profile IDs involved in changes; never use the current user's
    // link as a substitute for their old profile's URL.
    const selected=profileChanges.slice(0,20),ids=[...new Set(selected.flatMap(c=>[c.old.profileId,c.current.profileId]).filter(Boolean))];
    let urls=new Map();
    if(ids.length&&enabled())try{urls=await lookupLinks(ids);}catch{}
    const link=m=>m.profileId===null?'확인 불가':m.profileId===''?'없음':validLink(urls?.get?.(m.profileId))||'확인 불가';
    const type=m=>m.profileId?'오픈프로필':[1,2,4].includes(m.profileType)?'일반/기본 프로필 (유형 '+m.profileType+')':m.profileType===null?'확인 불가':'프로필 유형 '+m.profileType;
    for(const c of selected){
     const old=c.old,current=c.current;
     if(enabled())onProfileObserved(room,current.id,current.name,[link(old),link(current)]);
     const title=c.links?'오픈프로필 변경':'프로필 유형 변경';
     notices.push({target:current,title,body:(c.renamed?'[닉네임 변경]\n'+old.name+' → '+current.name+'\n\n':'')+ '['+title+']\n'+'전닉 : '+(old.name||'확인 불가')+'\n이전 오픈프로필 : '+link(old)+'\n\n현닉 : '+(current.name||'확인 불가')+'\n현재 오픈프로필 : '+link(current)+(c.types?'\n프로필 유형 : '+type(old)+' → '+type(current):'')});
    }
    if(!enabled()||!notices.length)continue;
    const plain=notices.filter(n=>!n.target);
    if(plain.length&&enabled())await send(room,plain.slice(0,20).map(n=>'['+n.title+']\n'+n.body).join('\n\n')+(plain.length>20?'\n\n외 '+(plain.length-20)+'건':''));
    for(const n of notices.filter(n=>n.target)){
     if(!enabled())break;
     const name=n.target.name||'이름 확인 불가';
     const summary='@'+name+'님이 프로필을 변경했습니다.';
     await send(room,fold(summary,n.body),{mentions:[{userId:n.target.id,at:[1],len:name.length}]});
    }
    if(profileChanges.length>selected.length&&enabled())await send(room,'추가 프로필 변경 '+(profileChanges.length-selected.length)+'건 (이번 검사 알림 한도 초과)');
   }catch(e){due.set(room,now()+(/(?:-401|429|rate.?limit)/i.test(String(e?.message||''))?Math.max(60000,failureIntervalMs):failureIntervalMs));logger.error('[BOT] profile watch room failed',JSON.stringify({room,reason:/^(?:MEMLIST|MEMBER|CHATONROOM|profile roster|invalid roster)[\w\s-]*$/.test(String(e?.message||''))?e.message:e?.name||'Error'}));}
   }
  }catch(e){joined=null;logger.error('[BOT] profile watch failed',e?.name||'Error');}finally{busy=false;}
 }
 function start(){if(!timer){timer=setInterval(()=>void tick(),intervalMs);timer.unref?.();}}
 function stop(){if(timer)clearInterval(timer);timer=null;reset();}
 function resetRoom(r){versions.set(r,(versions.get(r)||0)+1);baseline.delete(r);due.delete(r);}
 return {register,tick,start,stop,reset,pause,resetRoom,setAll:(r,on)=>set(r,'all',on)};
}
module.exports={createProfileWatch,readMember,fetchProfileRoster};
