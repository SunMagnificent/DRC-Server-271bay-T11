'use strict';
const crypto=require('node:crypto');
const adminAccess=require('./playground-admin');
const Engine=require('../public/playground/billiards/engine');
const rooms=new Map(), alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const LIMIT=500, VACANT=30000, GRACE=90000, LIFE=2*60*60*1000;
const codeFrom=x=>typeof x==='string'?x.trim().toUpperCase():'';
function send(ws,data){if(ws?.readyState===1)ws.send(JSON.stringify(data));}
function broadcast(r,data){for(const p of r.players)send(p?.ws,data);}
const online=p=>p?.ws?.readyState===1;
const connected=r=>r.players.every(online)&&(r.mode==='server'||r.players.every(p=>p.link));
function view(r){
  const linked=connected(r);
  return {id:r.id,mode:r.mode,stage:r.stage,round:r.round,breaker:(r.round-1)%2,epoch:r.epoch,linked,
    canStart:r.stage==='waiting'&&linked&&!!r.players[1]?.ready,finished:r.finished,
    players:r.players.map(p=>p?{name:p.name,online:online(p),ready:p.ready}:null)};
}
const notify=r=>broadcast(r,{type:'room',room:view(r)});
function resetLink(r){r.epoch++;for(const p of r.players)if(p)p.link=false;if(r.stage==='waiting'&&r.players[1])r.players[1].ready=false;}
function close(r,message){rooms.delete(r.id);for(const p of r.players)if(p){send(p.ws,{type:'closed',message});p.ws?.close(1000);}}
function expire(r,now=Date.now()){
  if(r.expires<=now){close(r,'房间已过期');return;}
  const [host,guest]=r.players;
  if(!online(host)&&now-host.seen>GRACE){close(r,'房主已离开，房间关闭');return;}
  if(guest&&!online(guest)&&now-guest.seen>(r.stage==='waiting'?VACANT:GRACE)) {
    if(r.stage==='playing'){close(r,'玩家长时间未重连，本局结束');return;}
    r.players[1]=null;resetLink(r);notify(r);
  }
}
function lookup(id){const r=rooms.get(codeFrom(id));if(r){expire(r);return rooms.get(r.id);}return null;}
function get(id){const r=lookup(id);if(!r)throw Error('台球房间不存在或已过期');return r;}
function player(user){return {id:String(user.uid),name:String(user.username||'玩家').slice(0,80),ws:null,ready:false,link:false,seen:Date.now()};}
function create(user,mode){
  if(!['server','lan','p2p'].includes(mode))throw Error('请选择有效的联机方式');
  const existing=[...rooms.values()].filter(r=>r.players[0].id===String(user.uid));
  const match=existing.find(r=>r.stage==='playing'&&online(r.players[0]));
  if(match)throw Error('你还有一局台球正在进行，请先退出原房间');
  for(const old of existing)close(old,'房主创建了新房间');
  if(rooms.size>=LIMIT)throw Error('台球房间暂时已满，请稍后重试');
  let id;do{id='T'+Array.from(crypto.randomBytes(7),b=>alphabet[b%32]).join('');}while(rooms.has(id));
  rooms.set(id,{id,mode,stage:'waiting',round:0,epoch:0,players:[player(user),null],expires:Date.now()+LIFE,finished:false});
  return id;
}
const seat=(r,uid)=>r.players.findIndex(p=>p?.id===String(uid));
function join(r,user){
  let i=seat(r,user.uid);if(i!==-1)return i;
  if(r.stage!=='waiting')throw Error('本局已经开始');
  if(r.players[1])throw Error('房间已满');
  r.players[1]=player(user);resetLink(r);notify(r);return 1;
}
const canInvite=(r,uid)=>!!r&&seat(r,uid)===0&&r.stage==='waiting'&&!r.players[1];
function attach(r,i,ws){
  const p=r.players[i],old=p.ws;p.ws=ws;p.seen=Date.now();
  if(old&&old!==ws){send(old,{type:'closed',message:'该账号已在另一页面连接'});old.close(1000);}
  resetLink(r);send(ws,{type:'hello',seat:i,room:view(r)});notify(r);
  if(r.mode==='server'&&r.state&&r.stage==='playing')send(ws,{type:'snapshot',round:r.round,state:r.state,wait:Math.max(0,r.readyAt-Date.now())});
}
function detach(r,i,ws){
  const p=r.players[i];if(!rooms.has(r.id)||p?.ws!==ws)return;
  p.ws=null;p.seen=Date.now();resetLink(r);notify(r);
}
function message(r,i,ws,m){
  if(!rooms.has(r.id)||r.players[i]?.ws!==ws)return;
  const p=r.players[i],other=r.players[1-i],now=Date.now();
  switch(m?.type){
    case 'leave':
      if(i===0||r.stage==='playing'){close(r,'玩家已离开，房间关闭');return;}
      r.players[1]=null;ws.close(1000);resetLink(r);notify(r);return;
    case 'signal': {
      if(r.mode==='server'||m.epoch!==r.epoch||!online(other)||!m.signal||typeof m.signal!=='object')return;
      send(other.ws,{type:'signal',epoch:r.epoch,from:i,signal:m.signal});return;
    }
    case 'link':
      if(r.mode==='server'||m.epoch!==r.epoch||typeof m.open!=='boolean')return;
      if(!m.open&&p.link){resetLink(r);notify(r);return;}
      p.link=m.open;notify(r);return;
    case 'retry':
      if(r.mode==='server'||now-(r.lastRetry||0)<2500)return;
      r.lastRetry=now;resetLink(r);notify(r);return;
    case 'ready':
      if(i!==1||r.stage!=='waiting'||!connected(r))throw Error('请等待双方连接就绪');
      p.ready=!p.ready;notify(r);return;
    case 'start':
      if(i!==0||!view(r).canStart)throw Error('请等待客人准备且连接就绪');
      r.round++;r.stage='playing';r.finished=false;r.readyAt=0;
      r.state=r.mode==='server'?Engine.initial((r.round-1)%2):null;
      notify(r);
      if(r.state)broadcast(r,{type:'snapshot',round:r.round,state:r.state,wait:0});
      return;
    case 'shot': {
      if(r.mode!=='server'||!connected(r)||r.stage!=='playing'||m.round!==r.round||r.state?.turn!==i||r.finished||now<r.readyAt)throw Error('现在不能出杆');
      const {angle,power,seq,place,technique,side,spin}=m.input||{};
      const input={angle,power,seq,technique,side,spin,place:Array.isArray(place)&&place.length===2?place:undefined};
      const assisted=m.assisted===true;
      if(assisted&&!adminAccess.allowed(p.id,ws.playgroundAdminAccess))throw Error('管理员登录已失效，请从独立入口重新登录');
      const hit=assisted?Engine.assisted(r.state,input,m.tracking===true):Engine.strike(r.state,input,false);
      r.state=hit.state;r.readyAt=Date.now()+hit.duration;r.finished=r.state.winner!==null;
      broadcast(r,{type:'shot',round:r.round,input,state:r.state,duration:hit.duration,frames:hit.frames.length?hit.frames:undefined});return;
    }
    case 'admin-count': {
      if(!adminAccess.allowed(p.id,ws.playgroundAdminAccess))throw Error('管理员登录已失效，请从独立入口重新登录');
      if(r.mode!=='server'||!connected(r)||r.stage!=='playing'||m.round!==r.round||r.state?.turn!==i||r.finished||now<r.readyAt||m.seq!==r.state.seq)throw Error('请在自己的回合、球停稳后调整');
      r.state=Engine.adjustCount(r.state,m.group,m.delta);
      broadcast(r,{type:'snapshot',round:r.round,state:r.state,wait:0});return;
    }
    case 'finished':
      if(i===0&&r.mode!=='server'&&r.stage==='playing'&&m.round===r.round){r.finished=true;notify(r);}return;
    case 'return':
      if(r.stage!=='playing'||!r.finished||m.round!==r.round||now<r.readyAt)throw Error('请等本局结束');
      r.stage='waiting';r.state=null;r.finished=false;r.players[1].ready=false;notify(r);return;
    default: throw Error('不支持的房间操作');
  }
}
setInterval(()=>{for(const r of rooms.values())expire(r);},5000).unref();
module.exports={create,get,lookup,join,seat,canInvite,send,attach,detach,message,view};
