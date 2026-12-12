(function(){
'use strict';
const E=window.Billiards,$=id=>document.getElementById(id), text=(id,s)=>{$(id).textContent=s;};
const show=(id,yes)=>{$(id).hidden=!yes;};
const params=new URLSearchParams(location.search),local=params.get('local')==='1';
const modes={server:'服务器',lan:'本地网络直连',p2p:'点对点'};
const API=new URL(window.PLAYGROUND_API_BASE||'/api/playground',location.href);
const canvas=$('table'),ctx=canvas.getContext('2d'),fine=$('fineAim');
if(!E||!ctx)return;
const colors=['#f9f6e9','#e9b519','#2457c4','#d83834','#7541a5','#ed7926','#289b55','#883539','#191e23'];
let token,capability,adminAvailable=false,assisted=false,tracking=false;try{token=localStorage.getItem('playground_token');capability=sessionStorage.getItem('playground_admin_access');}catch(_){}
if(token&&capability)fetch('/api/playground/admin-entry/access',{headers:{Authorization:'Bearer '+token,'X-Playground-Admin':capability},cache:'no-store'}).then(r=>r.json()).then(d=>{adminAvailable=d.enabled===true;refresh();}).catch(()=>{});
let room='',seat=-1,meta=null,ws,mesh,meshEpoch=-1,reconnect,reconnectCount=0,stopped=false,offline=false,linkWatch,waitSince=0;
let board=null,round=0,previous=0,angle=0,place=null,drag=null,resumeAt=0,animation=null,raf=0,unlock,requestTimer,toastTimer,ackUntil=0;
let host=null,hostUntil=0,hostRound=0,technique='flat',side=0,spin=0,preview=null,cueDrag=null;
let geometry={scale:1,x:0,y:0,portrait:false,w:1,h:1};
const name=i=>local?'玩家 '+(i+1):(meta&&meta.players[i]&&meta.players[i].name)||'玩家 '+(i+1);
function view(id){for(const x of ['menu','waiting','game'])show(x,id===x);document.body.classList.toggle('playing',id==='game');if(id==='game')requestAnimationFrame(resize);}
function toast(s){text('toast',s);show('toast',true);clearTimeout(toastTimer);toastTimer=setTimeout(()=>show('toast',false),4200);}
function report(e){toast(e.message||'操作未完成');}
const run=fn=>async e=>{e&&e.preventDefault();const b=e&&(e.submitter||(e.currentTarget.tagName==='FORM'?e.currentTarget.querySelector('button:not([type=button])'):e.currentTarget));if(b&&b.disabled)return;if((b&&b.tagName)==='BUTTON')b.disabled=true;try{await fn();}catch(err){report(err);}finally{if((b&&b.tagName)==='BUTTON')b.disabled=false;}};
async function api(path,body){
  if(!token)throw Error('联机请先从 DRC Manager 进入游乐场');
  const headers={Authorization:'Bearer '+token};if(body!==undefined)headers['Content-Type']='application/json';
  const res=await fetch(API.href.replace(/\/$/,'')+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store'});
  if(res.status===401)throw Error('登录已过期，请从 DRC Manager 重新进入游乐场');
  let d;try{d=await res.json();}catch(_){throw Error('暂时无法连接台球服务，请稍后再试');}
  if(!res.ok||!d.success)throw Error(d.message||'请求失败');return d;
}
function send(m){if((ws&&ws.readyState)!==1)return false;ws.send(JSON.stringify(m));return true;}
function peerSend(m){return (mesh&&mesh.send(1-seat,m))||false;}
function goRoom(id){room=id;history.replaceState({},'',`?room=${encodeURIComponent(id)}`);offline=true;view('waiting');text('roomCode',id);text('connection','正在连接等候室…');connect();}
function connect(){
  if(stopped||(ws&&ws.readyState)===0||(ws&&ws.readyState)===1)return;
  const url=new URL('/ws/playground/billiards',API);url.protocol=url.protocol==='http:'?'ws:':'wss:';
  const s=ws=new WebSocket(url.href);
  s.onopen=()=>{if(ws===s)send({type:'auth',token,room,capability});};
  s.onmessage=e=>{if(ws===s)try{handle(JSON.parse(e.data));}catch(error){report(error);}};
  s.onclose=e=>{
    if(s!==ws||stopped)return;
    if(e.code===1008){endRoom('无法连接房间，请检查登录状态后重试');return;}
    offline=true;clearPending();refresh();
    reconnect=setTimeout(connect,Math.min(5000,500*++reconnectCount));
  };
}
function endRoom(message){
  if($('friendsDialog').hasAttribute('open'))$('closeFriends').click();
  hideCue();
  stopped=true;clearTimeout(reconnect);clearTimeout(linkWatch);clearAnimation();
  if(ws&&ws.readyState<2)ws.close();dropMesh();view('menu');show('onlineMenu',true);
  board=null;meta=null;seat=-1;round=0;host=null;hostRound=0;hostUntil=0;meshEpoch=-1;
  history.replaceState({},'',location.pathname);if(message)toast(message);
}
function dropMesh(){const old=mesh;mesh=null;old&&old.close();}
function setMeta(next){
  const prev=meta;meta=next;offline=false;
  if(meta.stage==='waiting'){
    if((prev&&prev.stage)==='playing'){try{sessionStorage.removeItem(storageKey());}catch(_){} host=null;hostRound=0;board=null;clearAnimation();clearPending();}
    view('waiting');
  }else if(round!==meta.round){round=meta.round;board=null;clearAnimation();clearPending();place=null;angle=0;view('game');}
  if(meta.mode!=='server'&&meshEpoch!==meta.epoch){meshEpoch=meta.epoch;dropMesh();waitSince=Date.now();clearTimeout(linkWatch);linkWatch=setTimeout(refresh,9000);}
  if(meta.mode!=='server'&&seat>=0&&meta.players.every(p=>p&&p.online)&&typeof RTCPeerConnection==='function'&&window.DDZMesh){
    if(!mesh){
      const epoch=meshEpoch;
      const rtc=window.DDZMesh({seat,mode:meta.mode,
        signal:(to,signal)=>{if(mesh===rtc)send({type:'signal',epoch,signal});},
        onLink:(to,open)=>{if(mesh===rtc){send({type:'link',epoch,open});refresh();}},
        onData:(from,data)=>{if(mesh===rtc&&from===1-seat)peerData(data);}});
      mesh=rtc;
    }
    mesh.connect(1-seat);
  }
  if(meta.mode!=='server'&&meta.stage==='playing'&&seat===0&&hostRound!==round){
    hostRound=round;
    if((prev&&prev.stage)==='waiting')host=E.initial(meta.breaker);
    else {
      try{const saved=JSON.parse(sessionStorage.getItem(storageKey()));if((saved&&saved.round)===round){host=saved.state;hostUntil=saved.until||0;}}catch(_){}
      if(!host){toast('房主的直连球局已丢失，请退出后重新开房');}
    }
    if(host){saveHost();syncHostView();}
  }
  if(meta.mode!=='server'&&meta.stage==='playing'&&networkReady()&&(!(prev&&prev.linked)||prev.epoch!==meta.epoch||prev.stage!=='playing'||prev.round!==round)){
    if(seat===0)sendHostSnapshot();else peerSend({type:'sync',round});
  }
  refresh();
}
function handle(m){
  if(m.type==='hello'){seat=m.seat;reconnectCount=0;setMeta(m.room);}
  else if(m.type==='room')setMeta(m.room);
  else if(m.type==='signal'&&m.epoch===meshEpoch)mesh&&mesh.receive(m.from,m.signal);
  else if(m.type==='closed')endRoom(m.message);
  else if(m.type==='notice'){clearPending();if(String(m.message).includes('管理员登录已失效')){assisted=false;adminAvailable=false;}toast(m.message);refresh();}
  else if((meta&&meta.mode)==='server'&&m.round===round){
    if(m.type==='snapshot')snapshot(m.state,m.wait);
    else if(m.type==='shot')playShot(m.input,m.state,m.duration,m.frames);
  }
}
function networkReady(){return local||(!offline&&(meta&&meta.linked)&&(meta.mode==='server'||!!(mesh&&mesh.open(1-seat))));}
function waitingStatus(){
  if(offline)return '连接中断，正在重连…';
  if(!(meta&&meta.players[1]))return '等好友加入 · 客人准备后由房主开始';
  if(networkReady())return meta.players[1].ready?'客人已准备，等待房主开始':'连接就绪，等待客人准备';
  if(meta.mode!=='server'&&(typeof RTCPeerConnection!=='function'||!window.DDZMesh))return '当前浏览器不支持直连，请使用服务器模式';
  if(meta.mode!=='server'&&Date.now()-waitSince>=8500&&meta.players.every(p=>p&&p.online))
    return meta.mode==='lan'?'未连通，请确认两人连接同一 Wi‑Fi；也可另开服务器房':'未连通，可重试直连或另开服务器房';
  return '正在等待双方连接…';
}
function renderWaiting(){
  text('connection',waitingStatus());if(!meta)return;
  text('transport',modes[meta.mode]);
  const container=$('players');container.textContent='';meta.players.forEach((p,i)=>{
    const el=document.createElement('div');el.className='seat';const strong=document.createElement('b'),small=document.createElement('small');
    strong.textContent=p?p.name+(i===seat?'（我）':''):'等待好友';
    small.textContent=(i===0?'房主':'客人')+' · '+(!p?'空座':!p.online?'未连接':i===0?'已入座':p.ready?'已准备':'未准备');
    el.append(strong,small);container.appendChild(el);
  });
  show('invite',seat===0);$('invite').disabled=offline||!!meta.players[1];
  show('ready',seat===1);$('ready').disabled=!networkReady();text('ready',(meta.players[1]&&meta.players[1].ready)?'取消准备':'准备');
  show('start',seat===0);$('start').disabled=!networkReady()||!meta.canStart;
  show('retry',meta.mode!=='server'&&!networkReady()&&!offline&&meta.players.every(p=>p&&p.online));
}
function storageKey(){return 'billiards.host.'+room;}
function saveHost(){try{sessionStorage.setItem(storageKey(),JSON.stringify({round,state:host,until:hostUntil}));}catch(_){}}
function syncHostView(){if(host)snapshot(host,Math.max(0,hostUntil-Date.now()));}
function sendHostSnapshot(){
  if(!host)return;
  peerSend({type:'snapshot',round,state:host,wait:Math.max(0,hostUntil-Date.now())});
  if(host.winner!==null)send({type:'finished',round});
}
function hostShot(i,input){
  if(seat!==0||!host||host.turn!==i||Date.now()<hostUntil||!networkReady())throw Error('现在不能出杆');
  const effective={seq:(input&&input.seq),angle:(input&&input.angle),power:(input&&input.power),place:(input&&input.place),technique:(input&&input.technique),side:(input&&input.side),spin:(input&&input.spin)};
  const hit=E.strike(host,effective,true);
  host=hit.state;hostUntil=Date.now()+hit.duration;saveHost();
  peerSend({type:'shot',round,input:effective,state:host,duration:hit.duration});
  playShot(effective,host,hit.duration,hit.frames);
  if(host.winner!==null)send({type:'finished',round});
}
function peerData(m){
  if((meta&&meta.stage)!=='playing'||(m&&m.round)!==round||meta.mode==='server')return;
  if(seat===0){
    if(m.type==='sync')sendHostSnapshot();
    if(m.type==='shot')try{hostShot(1,m.input);}catch(e){peerSend({type:'notice',round,message:e.message});}
  }else {
    if(m.type==='snapshot'&&(!board||(m.state&&m.state.seq)>=board.seq)&&validBoard(m.state))snapshot(m.state,m.wait);
    if(m.type==='shot'&&validBoard(m.state))playShot(m.input,m.state,m.duration);
    if(m.type==='notice'){clearPending();toast(String(m.message).slice(0,120));refresh();}
  }
}
function validBoard(s){return s&&Array.isArray(s.balls)&&s.balls.length===16&&s.balls.every(b=>!b||Array.isArray(b)&&b.length===2&&b.every(Number.isFinite))&&[0,1].includes(s.turn)&&[0,1,null].includes(s.winner)&&Array.isArray(s.groups)&&s.groups.length===2&&Number.isInteger(s.seq);}
function clearPending(){ackUntil=0;clearTimeout(requestTimer);}
function clearAnimation(){animation=null;resumeAt=0;clearTimeout(unlock);}
function setWait(ms){
  clearTimeout(unlock);const wait=Math.max(0,Math.min(9000,Number(ms)||0));resumeAt=Date.now()+wait;
  if(wait)unlock=setTimeout(refresh,wait+5);
}
function snapshot(s,wait){clearPending();clearAnimation();resetCue();board=s;place=null;angle=0;setWait(wait);refresh();}
function playShot(input,final,duration,frames){
  clearPending();
  if(!board||board.seq!==(input&&input.seq)||final.seq!==board.seq+1){snapshot(final,duration);return;}
  let roll=Array.isArray(frames)&&frames.length>1?frames:null;
  if(!roll)try{roll=E.strike(board,input,true).frames;}catch(_){snapshot(final,0);return;}
  clearAnimation();resetCue();place=null;angle=0;
  animation={roll,end:final,started:performance.now()};setWait(duration);refresh();
}
function canAim(){return !!board&&!animation&&Date.now()>=resumeAt&&!ackUntil&&board.winner===null&&networkReady()&&(local||seat===board.turn);}
function fire(){
  if(!canAim()||board.free&&!E.legalPlace(board,place))return;
  const input=shotInput();
  if(local){const hit=assisted&&adminAvailable?E.assisted(board,input,tracking):E.strike(board,input);playShot(input,hit.state,hit.duration,hit.frames);return;}
  if(meta.mode!=='server'&&seat===0){hostShot(seat,input);return;}
  const msg={type:'shot',round,input,assisted:assisted&&adminAvailable,tracking};
  if(!(meta.mode==='server'?send(msg):peerSend(msg)))throw Error('连接中断，请稍后再试');
  ackUntil=Date.now()+5000;requestTimer=setTimeout(()=>{clearPending();if((meta&&meta.mode)!=='server')peerSend({type:'sync',round});refresh();},5000);refresh();
}
function refresh(){
  if(!$('waiting').hidden)renderWaiting();
  if($('game').hidden)return;
  const s=board,settled=s&&!animation&&Date.now()>=resumeAt,finished=settled&&s.winner!==null;
  const mine=s&&(local||s.turn===seat),aiming=canAim();
  text('turn',finished?'本局结束':s?local?`轮到 ${name(s.turn)}`:mine?'轮到你':`轮到 ${name(s.turn)}`:'正在摆球…');
  const label=g=>!g?'未分组':`${g===1?'全色':'半色'} ${E.remaining(s,g)}`;
  text('groups',s?s.groups[0]?(local?`1 ${label(s.groups[0])}  /  2 ${label(s.groups[1])}`:`我 ${label(s.groups[seat])}  /  对手 ${label(s.groups[1-seat])}`):'开放球桌':'');
  text('hint',!networkReady()?'对局已暂停，等待连接恢复…':!s?'正在同步球桌…':!settled?'球在滚动…':finished?s.message:
    ackUntil?'正在提交…':mine&&s.free&&!place?`${s.message} · 点桌面摆白球`:s.message);
  show('adminAssist',adminAvailable&&(local||(meta&&meta.mode==='server')));$('adminAssist').setAttribute('aria-pressed',String(assisted));
  const tools=$('adminTools'),adminOn=adminAvailable&&assisted&&(local||(meta&&meta.mode==='server'));
  show('adminTools',adminOn);$('adminTracking').setAttribute('aria-pressed',String(tracking));
  if(adminOn&&s){
    const solid=E.remaining(s,1),stripe=E.remaining(s,2);text('solidCount',solid);text('stripeCount',stripe);
    for(const b of tools.querySelectorAll('[data-group]')){
      const n=b.dataset.group==='1'?solid:stripe;
      b.disabled=!aiming||(b.dataset.delta==='1'?n>=7:!n||!s.groups[0]&&solid+stripe<=1);
    }
  }
  $('hit').disabled=!aiming||(s.free&&!E.legalPlace(s,place));$('power').disabled=!aiming;$('cueSettings').disabled=!aiming;fine.disabled=!aiming||(s.free&&!place);if(fine.disabled)resetFine();
  if(!aiming)hideCue();renderCue();
  show('gameRetry',!local&&(meta&&meta.mode)!=='server'&&!networkReady()&&!offline);
  show('result',!!finished);
  if(finished){text('winner',local?`${name(s.winner)} 获胜`:s.winner===seat?'你赢了':`${name(s.winner)} 获胜`);text('resultReason',s.message);}
  text('again',local?'再来一局':'返回等候室');$('again').disabled=!local&&(!networkReady()||(meta&&meta.mode)!=='server'&&!(meta&&meta.finished));
  repaint();
}
function resize(){
  if($('game').hidden)return;
  const {width:w,height:h}=canvas.getBoundingClientRect(),dpi=Math.min(2,devicePixelRatio||1);
  if(!w||!h)return;
  fine.style.setProperty('--fine-length',Math.max(48,fine.parentNode.clientHeight-8)+'px');
  canvas.width=Math.round(w*dpi);canvas.height=Math.round(h*dpi);
  const portrait=innerHeight>innerWidth;
  geometry={w,h,dpi,portrait,x:w/2,y:h/2,scale:portrait?Math.min(w/(E.H+52),h/(E.W+52)):Math.min(w/(E.W+52),h/(E.H+52))};
  repaint();
}
function circle(x,y,r,fill,stroke){ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);if(fill){ctx.fillStyle=fill;ctx.fill();}if(stroke){ctx.strokeStyle=stroke;ctx.stroke();}}
function roundRect(x,y,w,h,r,fill){ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();ctx.fillStyle=fill;ctx.fill();}
function cloth(){
  const {W,H,pockets}=E;
  const wood=ctx.createLinearGradient(0,-26,W,H+26);wood.addColorStop(0,'#5b3a23');wood.addColorStop(.5,'#32251b');wood.addColorStop(1,'#5b3a23');
  roundRect(-26,-26,W+52,H+52,24,wood);roundRect(-13,-13,W+26,H+26,15,'#153d2d');
  const felt=ctx.createLinearGradient(0,0,W,H);felt.addColorStop(0,'#1c644d');felt.addColorStop(1,'#104b3a');
  roundRect(0,0,W,H,11,felt);
  ctx.strokeStyle='#7fb29725';ctx.lineWidth=1.5;ctx.beginPath();ctx.moveTo(W/4,2);ctx.lineTo(W/4,H-2);ctx.stroke();circle(650,H/2,2,'#c7e1b976');
  for(let i=1;i<8;i++) if(i!==4){circle(W*i/8,-19,2.4,'#d5caa0');circle(W*i/8,H+19,2.4,'#d5caa0');}
  for(let i=1;i<4;i++){circle(-19,H*i/4,2.4,'#d5caa0');circle(W+19,H*i/4,2.4,'#d5caa0');}
  for(const [x,y] of pockets){circle(x,y,21,'#122822','#2c4635');circle(x,y,17,'#090f0b');}
}
function ball(p,i){
  const [x,y,z=0]=p,r=E.R;
  circle(x+1+z*.19,y+2+z*.16,r+1,'#0a201d66');
  ctx.save();
  if(z>0){ctx.translate(x,y);if(geometry.portrait)ctx.rotate(-Math.PI/2);ctx.translate(0,-z*.76);if(geometry.portrait)ctx.rotate(Math.PI/2);ctx.translate(-x,-y);}
  const base=colors[i>8?i-8:i];
  circle(x,y,r,i>8?colors[0]:base);
  if(i>8){ctx.save();ctx.clip();ctx.fillStyle=base;ctx.fillRect(x-r,y-r*.55,2*r,1.1*r);ctx.restore();}
  const light=ctx.createRadialGradient(x-r*.42,y-r*.46,0,x,y,r);
  light.addColorStop(0,'#ffffff83');light.addColorStop(.46,'#ffffff04');light.addColorStop(.95,'#18151b44');circle(x,y,r,light);
  if(i){circle(x,y,5.15,'#f7f2dd');ctx.save();ctx.translate(x,y);if(geometry.portrait)ctx.rotate(-Math.PI/2);ctx.fillStyle='#151c16';ctx.font='bold 7px system-ui';ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(String(i),0,.35);ctx.restore();}
  ctx.restore();
}
function guide(cue){
  const [x,y]=cue,dx=Math.cos(angle),dy=Math.sin(angle);
  let points,target;
  if(technique==='flat'&&side===0){
    const ray=E.aim(board,cue,angle);points=[cue,ray.point];target=ray.target;
  }else {
    const input=shotInput(),key=[board.seq,...cue,input.angle,input.power,technique,side,spin].join(',');
    if((preview&&preview.key)!==key){const roll=E.strike(board,input,true,true);preview={key,points:roll.frames.map(f=>f[0]).filter(Boolean),target:roll.first?board.balls[roll.first]:null};}
    ({points,target}=preview);
  }
  const [px,py]=points[points.length-1];
  ctx.lineWidth=1.65;ctx.setLineDash([5,4]);ctx.strokeStyle=technique==='jump'?'#b2e6ffbd':'#f3ffdc9e';ctx.beginPath();ctx.moveTo(x,y);for(const p of points)ctx.lineTo(p[0],p[1]);ctx.stroke();ctx.setLineDash([]);
  if(target){
    circle(px,py,E.R,null,'#d9f9c49c');const [a,b]=target,d=Math.hypot(a-px,b-py)||1;
    ctx.strokeStyle='#fff3aabc';ctx.beginPath();ctx.moveTo(a,b);ctx.lineTo(a+(a-px)*48/d,b+(b-py)*48/d);ctx.stroke();
  }
  const gap=E.R+8+Number($('power').value)*.12;
  ctx.lineCap='round';ctx.strokeStyle='#e8bf80';ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(x-dx*gap,y-dy*gap);ctx.lineTo(x-dx*(gap+125),y-dy*(gap+125));ctx.stroke();
  ctx.lineWidth=5.5;ctx.strokeStyle='#633b2c';ctx.beginPath();ctx.moveTo(x-dx*(gap+63),y-dy*(gap+63));ctx.lineTo(x-dx*(gap+125),y-dy*(gap+125));ctx.stroke();ctx.lineCap='butt';
}
function draw(now){
  raf=0;if($('game').hidden||!geometry.dpi)return;
  const g=geometry;ctx.setTransform(g.dpi,0,0,g.dpi,0,0);ctx.fillStyle='#17251b';ctx.fillRect(0,0,g.w,g.h);
  ctx.translate(g.x,g.y);ctx.scale(g.scale,g.scale);if(g.portrait)ctx.rotate(Math.PI/2);ctx.translate(-E.W/2,-E.H/2);cloth();
  let balls=(board&&board.balls);
  if(animation){
    const a=animation,k=Math.max(0,(now-a.started)/E.FRAME),i=Math.floor(k);
    if(i>=a.roll.length-1){animation=null;board=a.end;balls=board.balls;refresh();}
    else{
      const t=k-i;balls=a.roll[i].map((b,n)=>{const next=a.roll[i+1][n];return b&&next?[b[0]+(next[0]-b[0])*t,b[1]+(next[1]-b[1])*t,b[2]+(next[2]-b[2])*t]:b;});
      repaint();
    }
  }
  if(!balls)return;
  const cue=board.free?place:balls[0],aiming=canAim();
  if(!animation&&aiming&&cue)guide(cue);
  balls.forEach((b,i)=>{if(b)ball(b,i);});
  if(!animation&&board.free&&place&&aiming)ball(place,0);
}
function repaint(){if(!raf&&!$('game').hidden)raf=requestAnimationFrame(draw);}
function point(e){
  const r=canvas.getBoundingClientRect(),g=geometry,x=(e.clientX-r.left-g.x)/g.scale,y=(e.clientY-r.top-g.y)/g.scale;
  return g.portrait?[y+E.W/2,-x+E.H/2]:[x+E.W/2,y+E.H/2];
}
function cueBall(){return board.free?place:board.balls[0];}
const wrapAngle=a=>Math.atan2(Math.sin(a),Math.cos(a));
function bearing(c,p){return Math.atan2(p[1]-c[1],p[0]-c[0]);}
function aimAt(p){const c=cueBall();if(c&&Math.hypot(p[0]-c[0],p[1]-c[1])>E.R)angle=bearing(c,p);}
canvas.onpointerdown=e=>{
  if(!canAim()||drag)return;
  const cue=cueBall(),p=point(e);
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,from:cue&&Math.hypot(p[0]-cue[0],p[1]-cue[1])>2*E.R?bearing(cue,p):null,moved:false};
  if(canvas.setPointerCapture)canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove=e=>{
  if(!canAim())return;
  if(e.pointerType==='mouse'){aimAt(point(e));repaint();return;}
  if((drag&&drag.id)!==e.pointerId)return;
  if(!drag.moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<4)return;
  drag.moved=true;
  const cue=cueBall(),p=point(e);
  if(!cue)return;
  if(Math.hypot(p[0]-cue[0],p[1]-cue[1])<=2*E.R){drag.from=null;return;}
  const next=bearing(cue,p);
  if(drag.from!==null)angle=wrapAngle(angle+wrapAngle(next-drag.from));
  drag.from=next;repaint();
};
canvas.onpointerup=e=>{
  if((drag&&drag.id)!==e.pointerId)return;const was=drag;drag=null;
  if(!canAim()||was.moved)return;
  const p=point(e);
  if(board.free){
    if(E.legalPlace(board,p)){place=p;refresh();}
    else{toast('这里不能放白球');const el=$('tableArea');el.classList.add('bad-place');setTimeout(()=>el.classList.remove('bad-place'),520);}
  }else aimAt(p);
  repaint();
};
canvas.onpointercancel=canvas.onlostpointercapture=()=>{drag=null;};
let fineBase=null;
function resetFine(){fine.value='0';fineBase=null;fine.setAttribute('aria-valuetext','居中');}
fine.oninput=()=>{
  if(!canAim()||!cueBall()){resetFine();return;}
  if(fineBase===null)fineBase=angle;
  const delta=Number(fine.value);
  angle=wrapAngle(fineBase+delta*Math.PI/180);
  fine.setAttribute('aria-valuetext',`${delta} 度`);repaint();
};
fine.onchange=fine.onpointerup=fine.onpointercancel=fine.onblur=resetFine;
function openDialog(el){if(el.showModal)el.showModal();else{el.classList.add('legacy-dialog');el.setAttribute('open','');}}
function closeDialog(el){if(el.close)el.close();else el.removeAttribute('open');}
const cueDialog=$('cueDialog'),pad=$('cuePad');
const cueLabels={flat:'平杆',jump:'跳球',masse:'扎杆'};
const cueHelp={flat:'上方击点让白球跟进，下方回拉；左右加塞会改变碰库角度。正碰时用中杆可打出定杆。',jump:'力度越大，跳得越高、越远。白球跳出台面算犯规。',masse:'点白球左或右侧，让球绕弯；偏得越多，弧线越明显。'};
function shotInput(){const input={seq:board.seq,angle,power:Number($('power').value)/100,technique,side,spin};if(board.free)input.place=place;return input;}
function resetCue(){technique='flat';side=0;spin=0;preview=null;}
function renderCue(){
  text('cueSettings',technique==='flat'?(side||spin?'加塞':'杆法'):cueLabels[technique]);
  $('cueSettings').classList.toggle('cue-active',technique!=='flat'||!!(side||spin));
  text('cueHelp',cueHelp[technique]);
  for(const b of cueDialog.querySelectorAll('[data-cue]'))b.setAttribute('aria-pressed',String(b.dataset.cue===technique));
  $('cueDot').style.left=(50+side*36)+'%';$('cueDot').style.top=(50-spin*36)+'%';
}
function applyTip(x,y){const d=Math.max(1,Math.hypot(x,y));side=Math.round(x/d*1000)/1000;spin=Math.round(y/d*1000)/1000;const n=Math.hypot(side,spin);if(n>1){side/=n;spin/=n;}renderCue();repaint();}
function pointerTip(e){const r=pad.getBoundingClientRect();applyTip((e.clientX-r.left-r.width/2)/(r.width*.36),(r.top+r.height/2-e.clientY)/(r.height*.36));}
function hideCue(){if(!cueDialog.hasAttribute('open'))return;closeDialog(cueDialog);cueDrag=null;}
$('cueSettings').onclick=()=>{if(!canAim())return;renderCue();openDialog(cueDialog);};
$('cueDone').onclick=hideCue;$('cueReset').onclick=()=>{resetCue();renderCue();repaint();};
for(const b of cueDialog.querySelectorAll('[data-cue]'))b.onclick=()=>{technique=b.dataset.cue;if(technique==='masse'&&!side)applyTip(.74,0);else{renderCue();repaint();}};
for(const b of cueDialog.querySelectorAll('[data-tip]'))b.onclick=()=>applyTip(...b.dataset.tip.split(',').map(Number));
pad.onpointerdown=e=>{cueDrag=e.pointerId;pad.setPointerCapture(e.pointerId);pointerTip(e);};
pad.onpointermove=e=>{if(cueDrag===e.pointerId)pointerTip(e);};
pad.onpointerup=pad.onpointercancel=pad.onlostpointercapture=()=>{cueDrag=null;};
pad.onkeydown=e=>{const diff={ArrowLeft:[-.1,0],ArrowRight:[.1,0],ArrowUp:[0,.1],ArrowDown:[0,-.1]}[e.key];if(diff){e.preventDefault();applyTip(side+diff[0],spin+diff[1]);}};
$('power').oninput=()=>{text('powerValue',$('power').value+'%');repaint();};
$('adminTracking').onclick=()=>{tracking=!tracking;refresh();};
for(const button of $('adminTools').querySelectorAll('[data-group]'))button.onclick=()=>{
  if(!adminAvailable||!assisted||!canAim())return;
  const group=Number(button.dataset.group),delta=Number(button.dataset.delta);
  try{
    if(local){const next=E.adjustCount(board,group,delta);board=next;if(place&&!E.legalPlace(next,place))place=null;preview=null;refresh();return;}
    if(!send({type:'admin-count',round,seq:board.seq,group,delta}))throw Error('连接中断，请稍后再试');
    ackUntil=Date.now()+5000;requestTimer=setTimeout(()=>{clearPending();refresh();},5000);refresh();
  }catch(e){report(e);}
};
$('adminAssist').onclick=()=>{assisted=!assisted;refresh();};
$('hit').onclick=()=>{try{fire();}catch(e){report(e);}};
$('again').onclick=()=>{if(local){previous=1-previous;snapshot(E.initial(previous),0);}else send({type:'return',round});};
$('exit').onclick=()=>{if(!confirm(local?'结束本局并返回？':'退出会结束联机对局，确定退出？'))return;if(local)location.href='./';else{send({type:'leave'});endRoom();}};
$('leave').onclick=()=>{send({type:'leave'});endRoom();};
$('online').onclick=()=>show('onlineMenu',$('onlineMenu').hidden);
$('create').onsubmit=run(async e=>{const d=await api('/billiards/rooms',{mode:$('mode').value});stopped=false;goRoom(d.roomId);});
async function join(code){
  const id=code.trim().toUpperCase();if(!/^[A-Z0-9]{8}$/.test(id))throw Error('请输入 8 位房间码');
  const d=await api(`/billiards/rooms/${encodeURIComponent(id)}/join`,{});stopped=false;goRoom(d.roomId);
}
$('join').onsubmit=run(()=>join($('code').value));
$('start').onclick=()=>send({type:'start'});$('ready').onclick=()=>send({type:'ready'});
$('retry').onclick=$('gameRetry').onclick=()=>{send({type:'retry'});};
$('copy').onclick=run(async()=>{
  try{await navigator.clipboard.writeText(room);}catch(_){const sel=getSelection(),r=document.createRange();r.selectNodeContents($('roomCode'));sel.removeAllRanges();sel.addRange(r);if(!document.execCommand('copy'))throw Error('已选中房间码，请长按复制');sel.removeAllRanges();}toast('房间码已复制');
});
const dialog=$('friendsDialog');
$('invite').onclick=run(async()=>{
  openDialog(dialog);
  text('inviteStatus','正在读取好友…');$('friends').textContent='';$('sendInvite').disabled=true;
  try{const d=await api('/friends');for(const f of d.friends)$('friends').add(new Option(f.username,f.username));text('inviteStatus',d.friends.length?'':'好友列表为空');$('sendInvite').disabled=!d.friends.length;}
  catch(e){text('inviteStatus',e.message);}
});
$('closeFriends').onclick=()=>{closeDialog(dialog);};
$('inviteForm').onsubmit=run(async()=>{const invitee=$('friends').value;if(!invitee)return;
  try{await api('/invites',{invitee,roomId:room,gameType:'billiards'});text('inviteStatus',`已向 ${invitee} 发送邀请`);}catch(e){text('inviteStatus',e.message);}
});
window.addEventListener('resize',resize);if(typeof ResizeObserver==='function')new ResizeObserver(resize).observe($('tableArea'));
if(local){view('game');snapshot(E.initial(),0);}
else {
  view('menu');const code=params.get('room');
  if(code){$('code').value=code;show('onlineMenu',true);join(code).catch(report);}
}
window.billiardsReady=true;
})();
