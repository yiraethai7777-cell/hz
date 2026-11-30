'use strict';

const { resolveTarget } = require('./targets');

function registerVoiceRoom(core, {
  canManage, getAdapter, watchOpen, watchEnd, fetchMessage, inspectInvitation, getVoiceTime,
}) {
  const pending = new Set();
  // Display the shorter input names in help while accepting legacy commands.
  const inputNames={
    보룸제목변경:'보룸제목',
    보룸멤버:'보룸인원',
    보룸손든사람:'보룸손목록',
    보룸발언종료:'보룸발언반납',
    보룸마이크켜기:'보룸마이크온',
    보룸마이크끄기:'보룸마이크오프',
    보룸손들기켜기:'보룸손허용',
    보룸손들기끄기:'보룸손차단',
    보룸상대마이크끄기:'보룸뮤트',
    보룸공지변경:'보룸공지',
  };
  const register = (name, description, execute) => {
    const primary=inputNames[name]??name;
    const command={
    name:primary, description, section: 'MANAGEMENT', developing: true,
    async execute(event) {
      const reply = body => event.format('VOICE', body);
      if (!canManage(event)) return reply('관리 권한이 없습니다.');
      const adapter = getAdapter();
      if (!adapter) return reply('현재 보이스룸 기능을 사용할 수 없습니다.');
      const { roomId } = event;
      if (pending.has(roomId)) return reply('이 방의 보이스룸 요청을 처리 중입니다.');
      pending.add(roomId);
      try {
        return reply(await execute(event, adapter));
      } catch {
        return reply('보이스룸 요청을 처리하지 못했습니다. 카카오톡 앱에서 상태를 확인해 주세요.');
      } finally {
        pending.delete(roomId);
      }
    },
    };
    core.register(command);
    if(primary!==name)core.register({...command,name,hidden:true});
  };

  core.register({name:'보룸시간',section:'MANAGEMENT',developing:true,description:'보이스룸 시작 시각 및 진행 시간 확인',async execute(event){
    const reply=body=>event.format('VOICE',body);
    if(!canManage(event))return reply('관리 권한이 없습니다.');
    if(event.args.length)return reply('사용법 : -보룸시간');
    try{
      const state=await getVoiceTime?.(event.roomId);
      if(state?.state==='ended')return reply('현재 진행 중인 보이스룸이 없습니다.');
      if(state?.state==='ended-observed')return reply('마지막 보이스룸 종료 이벤트를 확인했습니다. 현재 개설 여부는 확인되지 않았습니다.');
      if(!state||!['active','observed'].includes(state.state))return reply('현재 보이스룸 상태를 확인할 수 없습니다.');
      const lines=['보이스룸 상태 : '+(state.state==='active'?'진행 중':'개설 감지 · 현재 상태 미확인')];
      if(!Number.isFinite(state.startedAt)||!Number.isFinite(state.elapsedMs))return reply(lines.concat('시작 시각 : 확인 불가','진행 시간 : 확인 불가').join('\n'));
      const timestamp=new Intl.DateTimeFormat('ko-KR',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(state.startedAt));
      const seconds=Math.max(0,Math.floor(state.elapsedMs/1000));
      const elapsed=Math.floor(seconds/3600)+'시간 '+Math.floor(seconds%3600/60)+'분 '+seconds%60+'초';
      lines.push((state.serverTime?'개설 시각':'개설 감지 시각')+' : '+timestamp+' KST');
      lines.push((state.state==='active'&&state.serverTime?'진행 시간':'감지 후 경과 시간')+' : '+elapsed);
      return reply(lines.join('\n'));
    }catch{return reply('보이스룸 시간을 확인할 수 없습니다.');}
  }});

  register('보룸시작', '보이스룸 시작 [제목]', async ({ roomId, args }, adapter) => {
    const title = args.join(' ') || '보이스룸';
    if ([...title].length > 40) return '보이스룸 제목은 40자까지 입력할 수 있습니다.';
    const watch = watchOpen(roomId);
    try {
      const result = await adapter.create({ roomId, title });
      if (result?.requestAccepted !== true) return '보룸을 시작하지 못했습니다.';
      return await watch?.wait(result.callId)
        ? '보룸을 시작하였습니다.'
        : '보룸 시작 요청을 보냈습니다. 개설 여부는 확인되지 않았습니다.';
    } finally {
      watch?.close();
    }
  });

  register('보룸제목변경', '보이스룸 제목 변경 (제목)', async ({ roomId, args }, adapter) => {
    const title=args.join(' ').trim();
    if(!title)return '사용법 : -보룸제목변경 (제목)';
    if([...title].length>40 || /[\x00-\x1f\x7f]/u.test(title))return '보이스룸 제목은 40자까지 입력할 수 있습니다.';
    if(typeof adapter.changeTitle!=='function')return '현재 보룸 제목을 변경할 수 없습니다.';
    const result=await adapter.changeTitle({roomId,title});
    if(result?.noLocalSession)return '봇이 현재 보룸에 참여 중이 아닙니다.';
    if(result?.moderatorRequired)return '봇에게 보룸 진행자 권한이 필요합니다.';
    if(result?.roleUnconfirmed)return '보룸 진행자 권한을 확인하지 못했습니다.';
    if(result?.unchanged)return '이미 같은 보룸 제목입니다.';
    if(result?.verified===true&&result?.requestAccepted===true)return '보룸 제목을 변경하였습니다.';
    if(result?.requestAccepted===true)return '보룸 제목 변경 요청은 승인되었으나 변경 여부는 확인되지 않았습니다.';
    return '보룸 제목 변경 요청을 처리하지 못했습니다.';
  });

  register('보룸퇴장', '보이스룸을 유지하고 봇만 퇴장', async ({roomId,args},adapter)=>{
    if(args.length)return '사용법 : -보룸퇴장';
    if(typeof adapter.leave!=='function')return '현재 보룸 퇴장 기능을 사용할 수 없습니다.';
    const result=await adapter.leave({roomId});
    if(result?.noLocalSession)return '봇이 현재 보룸에 참여 중이 아닙니다.';
    if(result?.soleModerator)return '봇이 유일한 진행자입니다. 다른 진행자를 지정한 후 퇴장해 주세요.';
    if(result?.roleUnconfirmed)return '보룸 진행자 정보를 확인하지 못했습니다.';
    if(result?.requestAccepted===true&&result?.localReleased===true)return '보룸에서 퇴장하였습니다.';
    if(result?.requestAccepted===true)return '보룸 퇴장 요청을 보냈습니다. 퇴장 여부는 확인되지 않았습니다.';
    return '보룸 퇴장 요청을 처리하지 못했습니다.';
  });

  register('보룸종료', '현재 방의 보이스룸 종료', async ({ roomId }, adapter) => {
    const state=await adapter.status?.({roomId});
    if(state?.stopAvailable===true){
      if(!state.localActive||!state.localCallId)return '현재 종료할 보룸이 없습니다.';
      const watch=watchEnd(roomId,state.localCallId);
      try{
        const result=await adapter.stop({roomId,voiceRoomId:state.localCallId});
        if(result?.soleModeratorRequired)return '봇이 유일한 진행자일 때만 보룸을 종료할 수 있습니다.';
        if(result?.roleUnconfirmed)return '보룸 진행자 권한을 확인하지 못했습니다.';
        if(result?.requestAccepted!==true)return '보룸 종료 요청을 처리하지 못했습니다.';
        return await watch?.wait()?'보룸을 종료하였습니다.':'보룸 종료 요청은 승인되었으나 실제 종료 여부는 확인되지 않았습니다.';
      }finally{watch?.close();}
    }
    if (typeof adapter.disconnect !== 'function') return '현재 보룸을 종료할 수 없습니다.';
    const result = await adapter.disconnect({ roomId });
    if (result?.localReleased === true) return '보룸을 종료 중 입니다..';
    if (result?.noLocalSession === true) return '현재 종료할 보룸이 없습니다.';
    return '보룸 종료 요청을 처리하지 못했습니다.';
  });

  register('보룸참가', '현재 방의 보이스룸에 봇 참가', async (event, adapter) => {
    const {roomId}=event;
    const state = await adapter.status({ roomId });
    if(state.localActive)return '봇이 이미 보룸에 참여 중입니다.';
    if (!state.joinTrialAvailable) return '보룸 참가 기능은 개발 중입니다.';
    const invitation = await inspectInvitation(roomId,event);
    const result = await adapter.join({ roomId, invitation });
    const reasons={ 'not-live':'현재 열린 보룸이 없습니다.','missing-call-id':'현재 보룸 접속 정보를 찾지 못했습니다.','missing-invitation':'현재 보룸 접속 정보를 찾지 못했습니다.','membership-unconfirmed':'봇의 채팅방 참여 정보를 확인하지 못했습니다.','endpoint-mismatch':'보룸 접속 정보가 일치하지 않습니다.','discovery-unavailable':'보룸 서버 접속 정보를 검증하지 못했습니다.','not-callable':'보룸 서버 검색에서 참가 가능한 정보를 찾지 못했습니다.','join-failed':'보룸 참가 준비 중 오류가 발생했습니다.','tls-unavailable':'보룸 서버 연결에 실패했습니다.','login-timeout':'보룸 서버 참가 응답 시간이 초과되었습니다.','server-rejected':'보룸 서버에서 참가 요청을 거절했습니다.','missing-response-code':'보룸 서버 참가 응답을 확인하지 못했습니다.','login-failed':'보룸 서버 참가에 실패했습니다.','already-active':'봇이 이미 보룸에 참여 중입니다.','busy':'다른 보룸 요청을 처리 중입니다.'};
    if(result?.requestAccepted!==true&&Object.hasOwn(reasons,result?.reason))return reasons[result.reason];
    return result?.verified===true?'보룸에 참가하였습니다.':result?.requestAccepted === true
      ? '보룸 참가 요청은 승인되었으나 참가 여부는 확인되지 않았습니다.'
      : '보룸 참가 요청을 처리하지 못했습니다.';
  });

  // Additional controls from the supplied RoomControls source.
  const roomControlErrors={
    noLocalSession:'봇이 현재 보룸에 참여 중이 아닙니다.',
    moderatorRequired:'봇에게 보룸 진행자 권한이 필요합니다.',
    roleUnconfirmed:'보룸 참가자 정보를 확인하지 못했습니다.',
    invalidTarget:'같은 보룸의 다른 참가자를 지정해 주세요.',
    invalidRole:'현재 역할 또는 상태에서는 실행할 수 없습니다.',
    unchanged:'이미 요청한 상태입니다.',
    handRequired:'현재 손든 참가자가 아닙니다.',
    handDisabled:'손들기가 차단되어 있습니다.',
    invalidContent:'공지 내용을 1~1000자로 입력해 주세요.',
    unavailable:'현재 해당 보룸 기능을 사용할 수 없습니다.',
  };
  const roleLabel={moderator:'진행자',speaker:'발언자',listener:'청취자'};
  const commands=[
    ['보룸상태','status','보이스룸 상태 조회'],
    ['보룸정보','status','보이스룸 정보 조회'],
    ['보룸멤버','members','보이스룸 참가자 목록 조회'],
    ['보룸손든사람','hands','손든 참가자 조회'],
    ['보룸손들기','raise','봇 손들기'],
    ['보룸손내리기','lower','봇 손내리기'],
    ['보룸발언종료','finishSpeaker','봇 발언 종료'],
    ['보룸마이크켜기','micOn','봇 마이크 켜기'],
    ['보룸마이크끄기','micOff','봇 마이크 끄기'],
    ['보룸손들기켜기','handOn','손들기 허용'],
    ['보룸손들기끄기','handOff','손들기 제한'],
    ['보룸승인','approve','손든 참가자 발언 승인','target'],
    ['보룸거절','reject','손든 참가자 발언 거절','target'],
    ['스피커회수','revokeSpeaker','발언권 회수','target'],
    ['진행자회수','revokeModerator','진행자 권한 회수','target'],
    ['보룸상대마이크끄기','muteTarget','대상 마이크 끄기','target'],
    ['보룸공지변경','notice','보이스룸 공지 변경','content'],
    ['보룸공지삭제','clearNotice','보이스룸 공지 삭제'],
  ];
  for(const [name,action,description,argType] of commands){
    register(name,description,async(event,adapter)=>{
      if(typeof adapter.controlRoom!=='function')return '현재 해당 보룸 기능을 사용할 수 없습니다.';
      const {roomId,msg,args}=event;
      const request={roomId,action};
      if(argType==='target'){
        const target=await resolveTarget({msg,args,roomId,fetchMessage});
        if(!target)return '대상을 멘션하거나 대상 메시지에 답장해 주세요.';
        request.targetUserId=target.id;
      }else if(argType==='content'){
        request.content=args.join(' ').trim();
        if(!request.content||[...request.content].length>1000)return '사용법 : -'+name+' (공지 내용, 최대 1000자)';
      }else if(args.length)return '사용법 : -'+name;
      const result=await adapter.controlRoom(request);
      for(const [key,value] of Object.entries(roomControlErrors))if(result?.[key])return value;
      if(result?.requestAccepted!==true)return '보룸 요청을 처리하지 못했습니다.';
      if(['status','members','hands'].includes(action)){
        const rows=result.members??[];
        const label=r=>roleLabel[r]??'미확인';
        const mic=result.mic==null?'미확인':result.mic?'켜짐':'꺼짐';
        if(action==='status')return ['제목 : '+(result.title||'없음'),'공지 : '+(result.notice||'없음'),'봇 역할 : '+label(result.role),'마이크 : '+mic,'참가자 : '+result.count+'명','손들기 : '+(result.handEnabled==null?'미확인':result.handEnabled?'허용':'제한')].join('\n');
        if(!rows.length)return action==='hands'?'확인된 손든 참가자가 없습니다.':'참가자가 없습니다.';
        return [(action==='hands'?'손든 참가자':'참가자')+' : '+rows.length+'명',...rows.slice(0,50).map(m=>m.id+' · '+label(m.role)+(m.hand?' · 손들기':'')),...(rows.length>50?['외 '+(rows.length-50)+'명']:[])].join('\n');
      }
      return description+' 요청을 서버가 승인했습니다.';
    });
  }

  for (const [label, role] of [['진행자', 'moderator'], ['스피커', 'speaker']]) {
    register(label + '주기', '대상에게 보이스룸 ' + label + ' 권한 주기', async (event, adapter) => {
      if (!adapter.grantRole) return label + ' 권한 주기 기능은 개발 중입니다.';
      const { roomId, msg, args } = event;
      const target = await resolveTarget({ msg, args, roomId, fetchMessage });
      if (!target) return '대상을 멘션하거나 대상 메시지에 답장해 주세요.';
      const result = await adapter.grantRole({ roomId, role, targetUserId: target.id });
      if(result?.noLocalSession)return '봇이 현재 보룸에 참여 중이 아닙니다.';
      if(result?.moderatorRequired)return '봇에게 보룸 진행자 권한이 필요합니다.';
      if(result?.roleUnconfirmed)return '보룸 참가자 권한을 확인하지 못했습니다.';
      if(result?.invalidTarget)return '같은 보룸의 다른 참가자를 지정해 주세요.';
      if(result?.invalidRole)return '대상의 현재 역할에서는 해당 권한을 줄 수 없습니다.';
      if(result?.unchanged)return '이미 '+label+' 권한을 가지고 있습니다.';
      return result?.verified===true?label+' 권한을 부여하였습니다.':result?.requestAccepted === true
        ? label + ' 권한 초대를 보냈습니다.'
        : label + ' 권한 요청을 처리하지 못했습니다.';
    });
    const accept=async ({ roomId }, adapter) => {
      const state = await adapter.status({ roomId });
      if(state.localActive===false)return '봇의 보룸 제어 연결이 없습니다. 보룸 화면에 참가 중으로 표시되어도 연결이 끊겼을 수 있습니다.';
      const available = role === 'moderator' ? state.moderatorAutoAcceptAvailable : state.speakerAutoAcceptAvailable;
      if (!available) return label + ' 권한 받기 기능은 개발 중입니다.';
      const result = await adapter.acceptRole({ roomId, role });
      if(result?.reason==='already-granted')return '봇이 이미 '+label+' 권한을 가지고 있습니다.';
      if(result?.reason==='role-unconfirmed')return '봇의 현재 보룸 권한을 확인하지 못했습니다.';
      return result?.verified===true?label+' 권한을 수락하였습니다.':result?.handled
        ? label + ' 권한 수락 요청을 보냈습니다. 참가자 목록에서 권한을 확인해 주세요.'
        : '현재 수락할 수 있는 ' + label + ' 초대를 확인하지 못했습니다.';
    };
    register(label+'받기','봇에 온 보이스룸 '+label+' 초대 수락',accept);
    register(label+'수락','봇에 온 보이스룸 '+label+' 초대 수락',accept);
  }
}

module.exports = { registerVoiceRoom };
