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
function createProfileWatch({dir,botId=()=>'',allowedRooms=null,isEnabled=()=>true,ready=()=>true,listRooms,fetchRoster,lookupLinks=async()=>new Map(),onProfileObserved=()=>{},send,audit,onPersist=()=>{},now=Date.now,logger=console,intervalMs=3000,roomIntervalMs=3000}={}){
 const file=dir?path.join(dir,'profile-watch-settings.json'):null,settings=new Map(),baseline=new Map(),due=new Map(),versions=new Map(),failures=new Map();
 let busy=false,timer=null,joined=null,roomsAt=0,generation=0;
 if(file){fs.mkdirSync(dir,{recursive:true,mode:0o700});try{const data=JSON.parse(fs.readFileSync(file,'utf8'));for(const [r,s] of Object.entries(data))if(id(r)&&(s?.nick===true||s?.profile===true))settings.set(r,{nick:s.nick===true,profile:s.profile===true});}catch(e){if(e.code!=='ENOENT')throw e;}}
 const get=r=>settings.get(r)||{nick:false,profile:false};
 function set(r,kind,on){
  const next=new Map(settings),s=kind==='all'?{nick:on,profile:on}:{...get(r),[kind]:on};
  if(s.nick||s.profile)next.set(r,s);else next.delete(r);
  if(file){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(Object.fromEntries(next)),{mode:0o600});fs.renameSync(tmp,file);onPersist('profile-watch-settings.json');}
  settings.clear();for(const [key,val] of next)settings.set(key,val);
  versions.set(r,(versions.get(r)||0)+1);baseline.delete(r);due.delete(r);failures.delete(r);joined=null;
 }
 function register(core){
  for(const [name,kind,label] of [['닉변감지','nick','닉네임 변경 감지'],['프로필감지','profile','프로필 변경 감지']])core.register({name,section:'OWNER',description:label+' (on/off)',execute:e=>{
   if(!canConfigure(e,botId))return format('ADMIN','방장, 부방장 및 봇 계정만 오픈채팅방에서 설정할 수 있습니다.');
   const value=e.args[0]?.toLowerCase(),state=get(e.roomId)[kind]?'ON':'OFF';
   if(e.args.length!==1||!['on','off'].includes(value))return format('ADMIN','사용법 : -'+name+' on/off\n현재 상태 : '+state);
   if(get(e.roomId)[kind]!== (value==='on'))set(e.roomId,kind,value==='on');
   audit?.record({roomId:e.roomId,actorId:e.userId,actorName:e.msg?.sender?.name,targetName:'현재 채팅방',command:'-'+name+' '+value,result:label+' '+value.toUpperCase()});
   return format('ADMIN',label+' : '+value.toUpperCase());
  }});
  core.register({name:'감지설정',section:'MANAGEMENT',description:'닉네임·프로필 감지 설정 확인',execute:e=>format('ADMIN','닉네임 변경 감지 : '+(get(e.roomId).nick?'ON':'OFF')+'\n프로필 변경 감지 : '+(get(e.roomId).profile?'ON':'OFF'))});
 }
 function reset(){generation++;baseline.clear();due.clear();failures.clear();joined=null;roomsAt=0;}
 async function tick(){
  if(busy||!ready()||![...settings.keys()].some(isEnabled))return;busy=true;
  const gen=generation;
  try{
   const at=now();
   if(!joined||at-roomsAt>=3000){
    const list=await listRooms();if(gen!==generation||!ready())return;
    if(!Array.isArray(list))throw Error('invalid rooms');
    joined=new Set(list.map(id).filter(Boolean));roomsAt=at;
    for(const r of baseline.keys())if(!joined.has(r))baseline.delete(r);
   }
   const rooms=[...settings.keys()].filter(r=>joined.has(r)&&isEnabled(r)&&(!allowedRooms||allowedRooms.has(r)));
   if(!rooms.length)return;
   for(const room of rooms){
   if(gen!==generation||!ready())break;
   if(!isEnabled(room)||!settings.has(room)||now()<(due.get(room)||0))continue;
   const ver=versions.get(room)||0,enabled=()=>gen===generation&&ready()&&isEnabled(room)&&ver===(versions.get(room)||0)&&settings.has(room);
   due.set(room,now()+roomIntervalMs);
   try{
    const raw=await fetchRoster(room);
    if(!enabled())continue;
    if(!Array.isArray(raw)||!raw.length)throw Error('invalid roster');
    const latest=new Map();
    for(const item of raw){const m=readMember(item);if(m&&m.id!==id(botId()))latest.set(m.id,m);}
    failures.delete(room);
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
   }catch(e){
    if(!enabled())continue;
    const count=(failures.get(room)||0)+1;failures.set(room,count);
    const limited=/(?:-401|429|rate.?limit)/i.test(String(e?.message||''));
    const retry=Math.max(limited?60000:0,Math.min(120000,3000*2**Math.min(count-1,6)));
    due.set(room,now()+retry);
    // Only locally generated, bounded diagnostic codes; do not dump server payloads.
    logger.error('[BOT] profile watch room failed',JSON.stringify({room,reason:e?.rosterCode||'watch-processing-error',retryMs:retry,failures:count}));
   }
   }
  }catch(e){joined=null;logger.error('[BOT] profile watch failed',e?.name||'Error');}finally{busy=false;}
 }
 function start(){if(!timer){timer=setInterval(()=>void tick(),intervalMs);timer.unref?.();}}
 function stop(){if(timer)clearInterval(timer);timer=null;reset();}
 function resetRoom(r){versions.set(r,(versions.get(r)||0)+1);baseline.delete(r);due.delete(r);failures.delete(r);}
 return {register,tick,start,stop,reset,resetRoom,setAll:(r,on)=>set(r,'all',on)};
}
module.exports={createProfileWatch,readMember};
