const crypto=require('crypto');
const {pool}=require('../db');
const R=require('../public/playground/doudizhu/rules');
const W=require('./ddz-wallet');
const rooms=new Map();
const send=(ws,data)=>{if(ws?.readyState===1)ws.send(JSON.stringify(data));};
const broadcast=(r,data)=>r.players.forEach(p=>send(p?.ws,data));
const links=(r,i)=>r.config.transport==='server'?[]:[0,1,2].filter(j=>i!==j&&(r.config.transport==='p2p'||i===0||j===0));
const ready=r=>r.players.every((p,i)=>p?.ready&&p.ws?.readyState===1&&links(r,i).every(j=>p.links.has(j)));
const meta=r=>({room:r.id,config:r.config,stage:r.stage,players:r.players.map(p=>p&&({name:p.name,ready:p.ready,online:p.ws?.readyState===1||r.stage==='playing'&&r.config.transport!=='server'})),canStart:ready(r)});
const notice=(r,message)=>broadcast(r,{type:'notice',message});
function lobby(r){broadcast(r,{type:'room',data:meta(r)});}
function get(code){const r=rooms.get(String(code).toUpperCase());if(!r||r.deadline<=Date.now())throw Error('房间不存在或已过期');return r;}
function member(r,uid){const i=r.players.findIndex(p=>p?.uid===Number(uid));if(i<0)throw Error('你不是房间成员');return i;}
async function create(uid,config){
  if(!['server','lan','p2p'].includes(config.transport)||![1,3,5].includes(config.rounds)||!['bid','grab'].includes(config.rule)||typeof config.counter!=='boolean'||!['all','three'].includes(config.counts))throw Error('房间设置无效');
  const [[u]]=await pool.query('SELECT id,username FROM users WHERE id=? AND is_active=TRUE',[uid]);if(!u)throw Error('账号不可用');
  for(let attempt=0;attempt<4;attempt++){
    const id=crypto.randomBytes(4).toString('hex').toUpperCase();
    try{await pool.query("INSERT INTO playground_matches (room_id,game_type,host_user_id,question_count,speed_seconds,questions_json,status) VALUES (?,'doudizhu',?,0,0,?,'waiting')",[id,uid,JSON.stringify(config)]);}catch(e){if(e.code==='ER_DUP_ENTRY')continue;throw e;}
    rooms.set(id,{id,config,players:[player(u),null,null],stage:'waiting',deadline:Date.now()+2*60*60*1000,number:0,history:new Map(),totals:[0,0,0]});return id;
  }throw Error('生成房间码失败，请重试');
}
const player=u=>({uid:Number(u.id),name:u.username,ready:false,links:new Set(),ws:null});
async function join(r,uid){
  let i=r.players.findIndex(p=>p?.uid===Number(uid));if(i>=0)return i;
  if(r.stage!=='waiting')throw Error('牌局已经开始');
  const [[u]]=await pool.query('SELECT id,username FROM users WHERE id=? AND is_active=TRUE',[uid]);if(!u)throw Error('账号不可用');
  i=r.players.findIndex(p=>p?.uid===Number(uid));if(i>=0)return i;
  i=r.players.indexOf(null);if(i===-1||r.stage!=='waiting')throw Error('房间已满或已开始');r.players[i]=player(u);lobby(r);return i;
}
const publicRound=q=>({id:q.id,number:q.number,first:q.first,expires:q.expires,at:q.at});
async function begin(r,delay=0){
  if(r.deadline<=Date.now())throw Error('房间已过期');
  const id=crypto.randomUUID(),expires=await W.reserve(id,r.players);
  const number=++r.number;r.q={id,expires,number,first:(number-1)%3,at:Date.now()+delay,reports:new Map(),deal:0};r.stage='playing';
  if(r.config.transport==='server')deal(r);
}
function deal(r){r.q.s=R.create(R.shuffle(crypto.randomInt),(r.q.first+r.q.deal)%3,r.config.rule);}
function state(r){r.players.forEach((p,i)=>send(p.ws,{type:'state',round:publicRound(r.q),board:R.view(r.q.s,i,r.config.counts==='all')}));}
async function finish(r,result,message){
  const q=r.q;if(q.finishing)return q.finishing;
  q.finishing=(async()=>{
    let summary={status:'void',message:message||'这局未结算',number:q.number};
    if(result){
      try{const balances=await W.settle(q.id,r.players,result.delta);r.totals=r.totals.map((n,i)=>n+result.delta[i]);summary={status:'settled',...result,balances,number:q.number};}
      catch(e){summary={status:'void',message:'QB 结算失败，本局未扣分',number:q.number};console.error('ddz settle:',e.message);}
    }
    if(summary.status==='void')await W.release(q.id).catch(e=>console.error('ddz release:',e.message));
    r.history.set(q.id,summary);r.stage='finished';summary.totals=r.totals.slice();
    if(summary.status==='settled'&&r.number<r.config.rounds){
      try{await begin(r,5500);summary.next=publicRound(r.q);}catch(e){summary.message=e.message;}
    }
    if(!summary.next)await pool.query("UPDATE playground_matches SET status='finished',finished_at=NOW() WHERE room_id=? AND game_type='doudizhu'",[r.id]).catch(e=>console.error('ddz close:',e.message));
    if(r.config.transport==='server'){
      broadcast(r,{type:'result',data:summary});
      if(summary.next)setTimeout(()=>{if(r.q?.id===summary.next.id&&r.stage==='playing')state(r);},Math.max(0,summary.next.at-Date.now())).unref();
    }
    return summary;
  })();return q.finishing;
}
async function start(r){
  if(r.stage!=='waiting'||!ready(r))throw Error('须三人在线、已准备且连接就绪');
  r.stage='starting';lobby(r);
  try{
    await begin(r,1100);
    if(!ready(r))throw Error('有人离开或连接未就绪，请重新准备');
    await pool.query("UPDATE playground_matches SET status='started',started_at=NOW() WHERE room_id=?",[r.id]);
    if(!ready(r))throw Error('有人离开或连接未就绪，请重新准备');
  }catch(e){if(r.q)await W.release(r.q.id);r.number=0;r.q=null;r.stage='waiting';await pool.query("UPDATE playground_matches SET status='waiting' WHERE room_id=?",[r.id]);lobby(r);throw e;}
  broadcast(r,{type:'start',data:publicRound(r.q)});if(r.config.transport==='server')state(r);
}
function attach(r,i,ws){
  const p=r.players[i];if(p.ws)p.ws.close();p.ws=ws;
  send(ws,{type:'hello',seat:i,data:meta(r)});
  if(r.stage==='waiting'||r.stage==='starting')lobby(r);
  else if(r.config.transport==='server'&&r.stage==='playing'){if(r.q.at>Date.now()&&r.number>1){const prev=[...r.history.values()].at(-1);if(prev)send(ws,{type:'result',data:prev});}else send(ws,{type:'state',round:publicRound(r.q),board:R.view(r.q.s,i,r.config.counts==='all')});}
  else if(r.stage==='finished'){const summary=[...r.history.values()].at(-1);if(summary)send(ws,{type:'result',data:summary});}
}
function detach(r,i,ws){
  const p=r.players[i];if(p?.ws!==ws)return;p.ws=null;
  if(['waiting','starting'].includes(r.stage)){
    p.ready=false;p.links.clear();r.players.forEach(p=>p?.links.delete(i));broadcast(r,{type:'linkDown',seat:i});lobby(r);
  }
}
async function message(r,i,ws,m){
  const p=r.players[i];if(p?.ws!==ws)return;
  if(m.type==='move'&&r.stage==='playing'&&r.config.transport==='server'){
    const q=r.q;if(q.finishing||m.round!==q.id||Date.now()<q.at||Date.now()>=q.expires)throw Error('本局暂不可操作');
    R.act(q.s,i,m.move);
    if(q.s.phase==='done')await finish(r,R.result(q.s));
    else if(q.s.phase==='redeal'){if(++q.deal>=20)await finish(r,null,'连续无人叫地主，本局未结算');else{deal(r);state(r);}}
    else state(r);return;
  }
  if(!['waiting','starting'].includes(r.stage))return;
  if(m.type==='ready'&&r.stage==='waiting'){p.ready=m.value===true;lobby(r);}
  if(m.type==='link'&&links(r,i).includes(m.to)){m.open===true?p.links.add(m.to):p.links.delete(m.to);lobby(r);}
  if(m.type==='signal'&&links(r,i).includes(m.to)&&m.signal&&JSON.stringify(m.signal).length<12000)send(r.players[m.to]?.ws,{type:'signal',from:i,signal:m.signal});
  if(m.type==='start'&&i===0)await start(r);
  if(m.type==='leave'&&r.stage==='waiting'){
    if(i===0){r.deadline=0;notice(r,'房主已关闭房间');broadcast(r,{type:'closed'});await pool.query("UPDATE playground_matches SET status='finished' WHERE room_id=?",[r.id]);}
    else {detach(r,i,ws);r.players[i]=null;lobby(r);} ws.close(1000,'left');
  }
}
function status(r,i,id){if(r.history.has(id))return r.history.get(id);if(id!==r.q?.id)throw Error('对局编号无效');return {status:'pending',received:r.q.reports.size,submitted:r.q.reports.has(i)};}
async function report(r,i,id,body){
  if(r.config.transport==='server')throw Error('服务器对局无需上报');
  if(r.history.has(id))return status(r,i,id);
  const q=r.q;if(q?.id!==id||r.stage!=='playing')throw Error('对局编号无效');
  if(q.finishing)return q.finishing;
  if(q.expires<=Date.now())return finish(r,null,'对局结算已超时');
  if(Date.now()<q.at)throw Error('对局尚未开始');
  if(q.reports.has(i))return status(r,i,id);
  const {deals,hands}=body;
  const result=R.verify(deals,q.first,r.config.rule);
  const sorted=a=>a.slice().sort((a,b)=>a-b).join(',');
  if(!Array.isArray(hands)||hands.length!==deals.length||!hands.every((h,j)=>Array.isArray(h)&&h.length===17&&h.every(Number.isInteger)&&sorted(h)===sorted(deals[j].deck.slice(i*17,i*17+17))))throw Error('本机起手牌与对局记录不一致');
  const hash=crypto.createHash('sha256').update(JSON.stringify(deals)).digest('hex');q.reports.set(i,hash);
  if(q.reports.size<3)return status(r,i,id);
  return new Set(q.reports.values()).size===1?finish(r,result):finish(r,null,'三方记录不一致，未扣 QB');
}
setInterval(()=>{const now=Date.now();for(const r of rooms.values()){
  if(r.stage==='playing'&&r.q.expires<=now)finish(r,null,'小局超时，未扣 QB').catch(console.error);
  if(r.deadline<=now&&r.stage!=='playing'){broadcast(r,{type:'closed'});r.players.forEach(p=>p?.ws?.close());rooms.delete(r.id);}
}W.cleanup?.();},15000).unref();
module.exports={create,get,join,member,meta,attach,detach,message,send,status,report};
