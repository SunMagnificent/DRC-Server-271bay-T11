(function(){
'use strict';
const R=window.DDZRules,$=id=>document.getElementById(id),API=window.PLAYGROUND_API_BASE||location.origin+'/api/playground';
let token;try{token=window.localStorage.getItem('playground_token');}catch(_){}
const params=new URLSearchParams(location.search);
const modes={server:'服务器',lan:'本地网络直连',p2p:'点对点对点'};
const ranks={11:'J',12:'Q',13:'K',14:'A',15:'2',16:'小王',17:'大王'},suits=['♠','♥','♣','♦'];
const text=(id,value)=>{$(id).textContent=value;};
let room='',seat=-1,meta,ws,mesh,round,board,host,networkClosed=false,closing=false,attempt=0,waitSince=0,noticeTimer,selection=new Set(),ledger=[],obs=[],pending,submitBusy=false,lastResult,moveBusy=false,moveTimer,startTimer,shownRound,handKey;
const directReady=new Map();let readyTimer;
function show(id,yes){$(id).hidden=!yes;if(id==='game')document.body.classList.toggle('inGame',yes);}
function releaseMove(){clearTimeout(moveTimer);moveBusy=false;}
function notice(msg){text('notice',msg);show('notice',true);clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>show('notice',false),5400);}
async function api(path,body){
  const headers={Authorization:'Bearer '+(token||'')};if(body!==undefined)headers['Content-Type']='application/json';
  const res=await fetch(API+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),cache:'no-store'});
  const d=await res.json();if(res.status===401)throw Error('游乐场登录已过期，请从 DRC Manager 重新进入');if(!res.ok||d.success===false)throw Error(d.message||'请求失败');return d;
}
const dd=(path,body)=>api('/doudizhu'+path,body);
const roomPath=()=>'/rooms/'+encodeURIComponent(room);
function run(fn){return async e=>{if(e)e.preventDefault();const target=e&&e.currentTarget;const b=(e&&e.submitter)||(target&&target.tagName==='FORM'?target.querySelector('button:not([type=button])'):target);if(b&&b.tagName==='BUTTON')b.disabled=true;try{await fn(e);}catch(e){notice(e.message);}finally{if(b&&b.tagName==='BUTTON'&&b.id!=='start')b.disabled=false;}};}
function item(parent,label,detail){const row=document.createElement(parent.tagName==='OL'?'li':'div');const a=document.createElement('span'),b=document.createElement('b');a.textContent=label;b.textContent=detail;row.append(a,b);parent.append(row);}
async function ranking(){const d=await dd('/ranking');text('qb',d.balance.toLocaleString()+' QB');text('myRank','我的第 '+d.rank+' 名');$('ranking').textContent='';d.rows.forEach((r,i)=>item($('ranking'),`${i+1}　${r.name}`,r.qb.toLocaleString()+' QB'));}
function goto(id){location.href='./?room='+encodeURIComponent(id);}
function signal(data){if(ws&&ws.readyState===1){ws.send(JSON.stringify(data));return true;}return false;}
function connect(){
  if(closing||networkClosed)return;
  const url=new URL(API,location.href);url.protocol=url.protocol==='http:'?'ws:':'wss:';url.pathname='/ws/playground/doudizhu';
  const s=ws=new WebSocket(url.href);
  s.onopen=()=>{if(ws===s)signal({type:'auth',token,room});};
  s.onmessage=e=>{if(ws===s)try{handle(JSON.parse(e.data));}catch(err){notice(err.message);}};
  s.onclose=e=>{if(s!==ws||closing||networkClosed)return;
    if(e.code===1008){notice('连接认证失败，请从 DRC Manager 重新进入');return;}
    text('network','连接中断，正在重连…');if(!meta||meta.config.transport==='server'||!round)setTimeout(connect,Math.min(6500,650*++attempt));
  };
}
function handle(m){
  if(m.type==='hello'){show('lobby',false);seat=m.seat;attempt=0;meta=m.data;if(meta.stage==='waiting'||meta.stage==='starting'){waitSince=Date.now();lobby();}else if(meta.config.transport!=='server'&&!pending)notice('直连牌局刷新后无法恢复，可在原设备保持页面等待结算');}
  if(m.type==='room'){meta=m.data;lobby();}
  if(m.type==='signal')mesh&&mesh.receive(m.from,m.signal);
  if(m.type==='linkDown')mesh&&mesh.drop(m.seat);
  if(m.type==='start'&&meta.config.transport!=='server')beginDirect(m.data);
  if(m.type==='state'){if(moveBusy&&board&&m.board.log.length>board.log.length)selection.clear();round=m.round;releaseMove();draw(m.board);}
  if(m.type==='result')result(m.data);
  if(m.type==='notice'){notice(m.message);releaseMove();if(board&&round&&!$('game').hidden)draw(board);if(meta&&meta.stage==='waiting')lobby();}
  if(m.type==='closed'){closing=true;mesh&&mesh.close();$('network').textContent='房间已关闭';notice('房间已关闭');setTimeout(()=>location.href='./',1200);}
}
function lobby(){
  show('lobby',false);show('waiting',true);show('game',false);show('score',false);
  const c=meta.config;
  text('roomCode',room);text('settings',[modes[c.transport],c.rounds+' 局',c.rule==='bid'?'叫分':'叫抢',c.counter?'记牌器开启':'记牌器关闭',c.counts==='all'?'始终显示对手牌数':'对手剩三张才显示'].join('　·　'));
  $('seats').textContent='';for(const [i,p] of meta.players.entries()){
    const node=document.createElement('div');node.className='seat';const name=document.createElement('b'),detail=document.createElement('small');
    name.textContent=(p&&p.name)||'等待好友';detail.textContent=[i===0?'房主':'座位 '+(i+1),i===seat?'我':'',p?(p.online?(p.ready?'已准备':'未准备'):'未连接'):'空位'].filter(Boolean).join(' · ');node.append(name,detail);$('seats').append(node);
  }
  const starting=meta.stage!=='waiting';$('ready').disabled=starting;text('ready',(meta.players[seat]&&meta.players[seat].ready)?'取消准备':'准备');show('invite',seat===0);show('start',seat===0);$('start').disabled=starting||!meta.canStart;$('leave').disabled=starting;
  if(c.transport!=='server'){
    if(!mesh&&typeof RTCPeerConnection==='function')mesh=window.DDZMesh({seat,mode:c.transport,signal:(to,s)=>signal({type:'signal',to,signal:s}),onLink:(to,open)=>{if(!networkClosed)signal({type:'link',to,open});else if(!open&&!pending)notice('有直连连接中断，无法继续时本局超时作废');},onData:peerData});
    meta.players.forEach((p,i)=>{if(p&&p.online&&i!==seat)mesh&&mesh.connect(i);});
  }
  const others=meta.players.map((p,i)=>({p,i})).filter(({i})=>i!==seat&&(c.transport==='p2p'||seat===0||i===0));
  const linked=c.transport==='server'||!!mesh&&others.every(({i,p})=>p&&p.online&&mesh.open(i));
  text('network',starting?'正在检查三人的可用 QB…':linked?'连接就绪 · 三人准备后由房主开始':!mesh?'此设备不支持直连，请创建服务器房间':Date.now()-waitSince>12000&&meta.players.every(p=>p&&p.online)?'直连尚未建立。局域网请确认在同一 Wi-Fi；连不上可另开服务器房。':'等待其他玩家及直连通道…');
}
setInterval(()=>{if(meta&&meta.stage==='waiting'&&!$('waiting').hidden)lobby();},2000);
function face(c){return ranks[R.rank(c)]||String(R.rank(c));}
const suit=c=>c>=52?'★':suits[c%4],red=c=>c===53||c<52&&c%2===1;
function pips(id,cards,label){const node=$(id);node.textContent='';if(label)node.append(label);for(const c of cards||[]){const p=document.createElement('span');p.className='pip'+(red(c)?' red':'');p.textContent=face(c)+suit(c);node.append(p);}}
const name=i=>(meta&&meta.players[i]&&meta.players[i].name)||'玩家 '+(i+1);
function slot(id,i,b){
  const el=$(id),active=b.turn===i&&['bid','grab','play'].includes(b.phase);
  el.textContent='';el.classList.toggle('active',active);
  const n=document.createElement('b'),d=document.createElement('small');n.textContent=name(i)+(i===seat?'（我）':'');
  const c=i===seat?b.hand.length:b.counts[i];
  if(active&&i!==seat){const tag=document.createElement('span');tag.className='turnMark';tag.textContent=b.phase==='play'?'出牌中':b.phase==='grab'?'抢地主中':'叫地主中';d.append(tag);}
  d.append([b.landlord===-1?'未定地主':b.landlord===i?'地主':'农民',Number.isInteger(c)?c+' 张':null].filter(Boolean).join(' · '));el.append(n,d);
}
function scoreHide(){show('lobby',false);show('waiting',false);show('game',true);show('score',false);}
const oneRow=window.matchMedia('(min-width: 701px), (min-width: 540px) and (max-height: 470px)');
function renderCounts(b){
  if(!meta.config.counter)return;
  const known=new Set(b.hand.concat(b.bottom||[]));
  b.log.forEach(m=>(m.cards||[]).forEach(c=>known.add(c)));
  const counts=Array(18).fill(0);for(let c=0;c<54;c++)if(!known.has(c))counts[R.rank(c)]++;
  const row=$('counts'),key=counts.join(',');if(row.dataset.key===key)return;
  row.dataset.key=key;row.textContent='';
  for(let i=3;i<=17;i++){
    const cell=document.createElement('span'),label=document.createElement('small');
    cell.className='countCell'+(counts[i]?'':' emptyCount');label.textContent=ranks[i]||i;
    cell.append(label,String(counts[i]));row.append(cell);
  }
}
function status(id,value){if($(id).textContent!==value)text(id,value);}
function updatePick(){
  const n=selection.size,b=board,play=$('playCards');
  if(play){
    const combo=n&&R.combo(Array.from(selection)),ok=R.beats(combo,b.last&&b.last.combo);
    play.disabled=moveBusy||Date.now()<round.at||!ok;
    status('pickHint',moveBusy?'正在提交…':!n?'点选手牌，再点「出牌」':ok?'已选 '+n+' 张，可以出牌':!combo?'已选 '+n+' 张 · 牌型不成立':'已选 '+n+' 张 · 压不过桌上的牌');
  }else status('pickHint',n?'已选 '+n+' 张 · 再点一次可取消':'');
}
function renderHand(b){
  const hand=$('hand'),split=!oneRow.matches&&b.hand.length>10?Math.ceil(b.hand.length/2):b.hand.length;
  const key=split+':'+b.hand.join(',');
  if(key!==handKey){
    handKey=key;hand.textContent='';
    for(let i=0;i<b.hand.length;i+=split){
      const row=document.createElement('div'),cards=b.hand.slice(i,i+split);row.className='handRow';row.style.maxWidth=(cards.length*54)+'px';
      for(const c of cards){
        const button=document.createElement('button'),front=document.createElement('span'),rank=document.createElement('span'),sym=document.createElement('small');
        button.type='button';button.className='card'+(red(c)?' red':'');button.setAttribute('aria-label',face(c)+(c<52?' '+suit(c):''));
        front.className='cardFace';if(c>=52)rank.className='joker';rank.textContent=face(c);sym.textContent=suit(c);front.append(rank,sym);button.append(front);row.append(button);
        button.onclick=()=>{if(moveBusy)return;selection.has(c)?selection.delete(c):selection.add(c);markCard(button,c);updatePick();};
      }
      hand.append(row);
    }
  }
  Array.from(hand.querySelectorAll('.card')).forEach((el,i)=>markCard(el,b.hand[i]));
}
function markCard(button,c){const on=selection.has(c);button.classList.toggle('chosen',on);button.setAttribute('aria-pressed',String(on));}
oneRow.addListener(()=>{if(board&&!$('game').hidden)renderHand(board);});
function draw(b){
  if(shownRound!==round.id||board&&board.phase==='redeal')selection.clear();
  shownRound=round.id;board=b;scoreHide();for(const c of selection)if(!b.hand.includes(c))selection.delete(c);
  slot('left',(seat+2)%3,b);slot('right',(seat+1)%3,b);slot('self',seat,b);
  text('round',`第 ${round.number} / ${meta.config.rounds} 局　·　${b.mult} 倍`);text('mode',modes[meta.config.transport]);
  pips('bottom',b.bottom,b.bottom?'底牌　':'底牌尚未亮出');pips('desk',b.last&&b.last.cards,b.last?name(b.last.seat)+'：':'');
  const last=b.log[b.log.length-1],myTurn=b.turn===seat&&['bid','grab','play'].includes(b.phase);
  const action=b.phase==='play'?'出牌':b.phase==='grab'?'抢地主':'叫地主';
  text('activity',last&&last.type==='pass'?name(last.seat)+' 不出':last&&last.type==='bid'?name(last.seat)+(last.value?meta.config.rule==='bid'?' 叫 '+last.value+' 分':' 叫／抢地主':' 不叫／不抢'):!b.last&&b.phase==='play'?'新一轮，由当前玩家领出':'');
  $('game').firstElementChild.classList.toggle('myTurn',myTurn);
  status('turnHint',b.phase==='done'?'本局已结束':b.phase==='redeal'?'无人叫地主，正在重发':moveBusy?'正在提交操作…':myTurn?'轮到你'+action:'等待对手'+action);
  show('counter',meta.config.counter);renderCounts(b);renderHand(b);
  const controls=$('controls');controls.textContent='';const btn=(label,move,secondary=false)=>{const el=document.createElement('button');el.type='button';el.textContent=label;if(secondary)el.className='secondary';el.disabled=moveBusy||Date.now()<round.at;el.onclick=()=>makeMove(typeof move==='function'?move():move);controls.append(el);return el;};
  if(myTurn){if(b.phase==='bid'||b.phase==='grab'){btn(b.phase==='grab'?'不抢':'不叫',{type:'bid',value:0},true);if(meta.config.rule==='bid'){for(let i=b.bid+1;i<=3;i++)btn(i+' 分',{type:'bid',value:i});}else btn(b.phase==='grab'?'抢地主':'叫地主',{type:'bid',value:1});}
  if(b.phase==='play'){if(b.last)btn('不出',{type:'pass'},true);const play=btn('出牌',()=>({type:'play',cards:[...selection]}));play.id='playCards';play.className='playMain';}}
  updatePick();clearTimeout(startTimer);
  const delay=round.at-Date.now();if(delay>0&&delay<6000)startTimer=setTimeout(()=>{if(board===b&&!$('game').hidden)draw(b);},delay+20);
}
function makeMove(move){
  if(moveBusy||!round||board.turn!==seat)return;
  if(move.type==='play'&&!R.beats(R.combo(move.cards),board.last&&board.last.combo)){notice('请选择有效且能压过桌面的牌');return;}
  if(meta.config.transport==='server'){if(!signal({type:'move',round:round.id,move})){notice('正在重连，请稍后操作');return;}}
  else if(seat===0){try{hostMove(0,move);}catch(e){notice(e.message);}return;}
  else if(!mesh||!mesh.send(0,{type:'move',id:round.id,move})){notice('与房主的直连已断开');return;}
  moveBusy=true;draw(board);moveTimer=setTimeout(()=>{releaseMove();if(!$('game').hidden)draw(board);},3000);
}
function random(n){const a=new Uint32Array(1),limit=2**32-(2**32%n);do{crypto.getRandomValues(a);}while(a[0]>=limit);return a[0]%n;}
function beginDirect(q){
  if((round&&round.id)===q.id)return;
  round=q;board=null;host=null;obs=[];ledger=[];selection.clear();releaseMove();networkClosed=true;if(ws){ws.close();ws=null;}
  show('waiting',false);
  if(seat===0)maybeDeal(q);else {
    clearInterval(readyTimer);const ping=()=>{if((round&&round.id)!==q.id||board||Date.now()>q.expires){clearInterval(readyTimer);return;}mesh&&mesh.send(0,{type:'dealReady',id:q.id});};
    readyTimer=setInterval(ping,750);ping();
  }
  setTimeout(()=>{if((round&&round.id)===q.id&&!pending)dd(roomPath()+'/rounds/'+q.id).then(({data})=>{if(data.status==='void')result(data);}).catch(()=>{});},Math.max(0,q.expires-Date.now()+16000));
}
function maybeDeal(q){
  if(host||!q||(directReady.get(q.id)&&directReady.get(q.id).size)!==2)return;
  setTimeout(()=>{if((round&&round.id)===q.id&&!host)hostDeal();},Math.max(0,q.at-Date.now()));
}
function hostDeal(){
  const deck=R.shuffle(random),deal=ledger.length;
  host=R.create(deck,(round.first+deal)%3,meta.config.rule);
  ledger.push({deck,log:host.log});hostState();
}
function hostState(){
  const i=ledger.length-1;for(const j of [1,2,0]){
    const b=R.view(host,j,meta.config.counts==='all');
    if(j===0)observe(i,b);else mesh.send(j,{type:'board',id:round.id,deal:i,board:b});
  }
}
function hostMove(from,move){
  if(!host||Date.now()<round.at||Date.now()>=round.expires)throw Error('本局暂不可操作');
  R.act(host,from,move);if(from===0)selection.clear();hostState();
  if(host.phase==='redeal'){if(ledger.length<20)setTimeout(hostDeal,900);else notice('连续无人叫地主，本局将超时作废');}
  if(host.phase==='done'){
    for(const j of [1,2])mesh.send(j,{type:'proof',id:round.id,decks:ledger.map(x=>x.deck)});
    proof(ledger.map(x=>x.deck));
  }
}
function observe(deal,b){
  if(!Number.isInteger(deal)||deal<0||deal>19||!b||!Array.isArray(b.hand)||!Array.isArray(b.log))return;
  let old=obs[deal];
  if(!old){if(deal!==obs.length||b.hand.length!==17||b.log.length||obs.length&&obs[obs.length-1].phase!=='redeal')return;old={hand:b.hand,log:[],phase:b.phase};obs.push(old);}
  if(b.log.length!==old.log.length&&b.log.length!==old.log.length+1||old.log.some((m,i)=>JSON.stringify(m)!==JSON.stringify(b.log[i])))return;
  if(moveBusy&&b.log.length>old.log.length)selection.clear();old.log=b.log;old.phase=b.phase;releaseMove();draw(b);
}
function peerData(from,m){
  if(seat===0&&m.type==='dealReady'&&typeof m.id==='string'&&m.id.length===36){
    if((round&&round.id)!==m.id&&(lastResult&&lastResult.next&&lastResult.next.id)!==m.id&&directReady.size>=8)return;
    if(!directReady.has(m.id))directReady.set(m.id,new Set());directReady.get(m.id).add(from);if((round&&round.id)===m.id)maybeDeal(round);return;
  }
  if(!round||m.id!==round.id)return;
  if(seat===0&&m.type==='move')try{hostMove(from,m.move);}catch(e){mesh.send(from,{type:'error',id:round.id,message:e.message});}
  if(from!==0||seat===0)return;
  if(m.type==='board')observe(m.deal,m.board);
  if(m.type==='proof')proof(m.decks);
  if(m.type==='error'){releaseMove();notice(m.message);if(board)draw(board);}
}
function proof(decks){
  if(!Array.isArray(decks)||decks.length!==obs.length||(obs.length&&obs[obs.length-1].phase)!=='done')return;
  const deals=obs.map((d,i)=>({deck:decks[i],log:d.log}));try{R.verify(deals,round.first,meta.config.rule);}catch(e){notice(e.message);return;}
  pending={id:round.id,body:{deals,hands:obs.map(d=>d.hand)}};try{sessionStorage.setItem('ddz-proof:'+room,JSON.stringify(pending));}catch(_){};
  show('game',false);show('score',true);text('scoreTitle','结算待同步');text('scoreInfo','三位玩家正在各自提交牌局记录…');show('retry',true);submit();
}
async function submit(){
  if(!pending||submitBusy)return;
  submitBusy=true;const id=pending.id;
  try{
    const {data}=await dd(roomPath()+'/rounds/'+id,pending.sent?undefined:pending.body);
    if(data.status==='pending'){pending.sent=data.submitted;text('scoreInfo',`已收到 ${data.received} / 3 位玩家的记录，正在等待结算。`);setTimeout(submit,1800);}
    else{pending=null;sessionStorage.removeItem('ddz-proof:'+room);result(data);}
  }catch(e){text('scoreInfo',e.message+'。可重试同步。');if((pending&&pending.id)===id)setTimeout(submit,5000);}
  finally{submitBusy=false;}
}
function result(d){
  lastResult=d;releaseMove();show('waiting',false);show('game',false);show('score',true);show('retry',false);show('back',!d.next);
  const final=!d.next;
  text('scoreTitle',d.status==='settled'?(final?'整桌战报':'小局结算'):'本局未结算');
  text('scoreInfo',d.status==='settled'?`第 ${d.number} 局 · ${d.winner===d.landlord?'地主':'农民'}获胜 · ${d.mult} 倍${d.next?' · 即将开始下一小局':''}${d.message?' · '+d.message:''}`:d.message||'未扣 QB');
  const scores=$('scores');scores.textContent='';if(d.balances&&seat>=0)text('qb',d.balances[seat].toLocaleString()+' QB');
  if(d.totals)for(let i=0;i<3;i++)item(scores,name(i),[d.delta&&'本局 '+(d.delta[i]>0?'+':'')+d.delta[i],final&&'累计 '+(d.totals[i]>0?'+':'')+d.totals[i]].filter(Boolean).join('　')+' QB');
  if(d.next&&meta&&meta.config.transport!=='server')beginDirect(d.next);
}
$('create').onclick=()=>{if(!token)return notice('请从 DRC Manager 进入');openDialog('createDialog');};
$('setup').onsubmit=run(async()=>{const v=new FormData($('setup'));const d=await dd('/rooms',{transport:v.get('transport'),rounds:Number(v.get('rounds')),rule:v.get('rule'),counter:v.get('counter')==='yes',counts:v.get('counts')});goto(d.roomId);});
$('join').onsubmit=run(async()=>{const id=$('code').value.trim().toUpperCase();if(!/^[A-Z0-9]{8}$/.test(id))throw Error('请输入 8 位房间码');await dd('/rooms/'+id+'/join',{});goto(id);});
$('ready').onclick=()=>{if(!signal({type:'ready',value:!(meta.players[seat]&&meta.players[seat].ready)}))notice('正在重连');};
$('start').onclick=()=>{if(signal({type:'start'}))$('start').disabled=true;};
$('leave').onclick=()=>{if(!signal({type:'leave'})){location.href='./';return;}closing=true;setTimeout(()=>location.href='./',170);};
$('copy').onclick=run(async()=>{if(navigator.clipboard&&navigator.clipboard.writeText){try{await navigator.clipboard.writeText(room);notice('已复制 '+room);return;}catch(_){}} {const a=document.createElement('textarea');a.value=room;document.body.append(a);a.select();const ok=document.execCommand('copy');a.remove();if(!ok)throw Error('请长按房间码手动复制');}notice('已复制 '+room);});
$('invite').onclick=run(async()=>{openDialog('inviteDialog');text('inviteStatus','正在读取好友…');$('friends').textContent='';try{const d=await api('/friends');for(const f of d.friends)$('friends').add(new Option(f.username,f.username));text('inviteStatus',d.friends.length?'':'好友列表为空');}catch(e){text('inviteStatus',e.message);}});
$('inviteForm').onsubmit=run(async()=>{const invitee=$('friends').value;if(!invitee)return;text('inviteStatus','发送中…');try{await api('/invites',{invitee,roomId:room,gameType:'doudizhu'});text('inviteStatus','已向 '+invitee+' 发出邀请，可以继续邀请另一位好友。');}catch(e){text('inviteStatus',e.message);}});
$('retry').onclick=submit;
let activeDialog,returnFocus;
function openDialog(id){activeDialog=$(id);returnFocus=document.activeElement;activeDialog.hidden=false;activeDialog.querySelector('[data-close]').focus();}
function closeDialog(){if(!activeDialog)return;activeDialog.hidden=true;activeDialog=null;if(returnFocus&&returnFocus.focus)returnFocus.focus();}
Array.from(document.querySelectorAll('[data-close]')).forEach(b=>b.onclick=closeDialog);
Array.from(document.querySelectorAll('.modal')).forEach(el=>el.onclick=e=>{if(e.target===el)closeDialog();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeDialog();});
if(!token){text('qb','未登录');notice('请从 DRC Manager 登录游乐场后进入斗地主');}else{
  ranking().catch(e=>{text('qb','QB 暂不可用');notice(e.message);});
  if(params.has('room')){
    room=params.get('room').toUpperCase();
    dd(roomPath()+'/join',{}).then(()=>{
      try{pending=JSON.parse(sessionStorage.getItem('ddz-proof:'+room)||'null');}catch(_){}
      connect();if(pending){show('lobby',false);show('score',true);show('retry',true);text('scoreTitle','结算待同步');setTimeout(submit,500);}
    }).catch(e=>notice(e.message));
  }
}
})();
