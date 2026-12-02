'use strict';
const {format}=require('../core');
const id=r=>typeof r==='string'&&/^[1-9]\d*$/u.test(r);
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function registerBroadcast(core,{isBot,enabled,listRooms,allowedRooms=null,send,ready=()=>true,wait=pause,intervalMs=750}){
 let running=false;
 const eligible=r=>id(r)&&(!allowedRooms||allowedRooms.has(r))&&enabled(r);
 core.register({name:'전체공지',section:'BOT',description:'봇이 켜진 모든 오픈채팅방에 공지 전송 (봇 계정 전용)',execute:async e=>{
  if(!isBot(e.userId))return format('ADMIN','봇 계정만 사용할 수 있습니다.');
  const match=typeof e.text==='string'?/^!\s*전체공지(?:\s+|$)/u.exec(e.text):null;
  const body=match?e.text.slice(match[0].length).trim():'';
  if(!body)return format('ADMIN','사용법 : !전체공지 (내용)');
  if([...body].length>1000)return format('ADMIN','공지 내용은 1,000자 이내로 입력해 주세요.');
  if(running)return format('ADMIN','이미 전체 공지를 전송하고 있습니다.');
  if(!ready())return format('SYSTEM','카카오톡 연결을 확인할 수 없습니다.');
  const targets=[...new Set(listRooms())].filter(eligible);
  if(!targets.length)return format('SYSTEM','공지를 전송할 활성 채팅방이 없습니다.');
  running=true;
  let success=0,failed=0,skipped=0;
  try{
   for(let i=0;i<targets.length;i++){
    const r=targets[i];
    if(!ready()||!eligible(r)||!listRooms().includes(r)){skipped++;continue;}
    if(i>0)await wait(intervalMs);
    if(!ready()||!eligible(r)||!listRooms().includes(r)){skipped++;continue;}
    try{await send(r,body);success++;}catch{failed++;}
   }
   return format('SYSTEM','전체공지 전송 결과\n성공 : '+success+'개 방\n실패 : '+failed+'개 방\n건너뜀 : '+skipped+'개 방');
  }finally{running=false;}
 }});
}
module.exports={registerBroadcast};
