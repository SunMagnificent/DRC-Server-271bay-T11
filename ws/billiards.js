'use strict';
const {allowsPlaygroundOrigin}=require('../lib/config');
const {WebSocketServer}=require('ws');
const {verifyToken}=require('../lib/auth');
const rooms=require('../lib/billiards-room');
const access=require('../lib/playground-admin');
const wss=new WebSocketServer({noServer:true,maxPayload:16*1024});
wss.on('connection',(ws,req)=>{
  if(!allowsPlaygroundOrigin(req.headers.origin,req.headers.host)){
    ws.close(1008,'origin');return;
  }
  let room,seat,count=0,windowStart=Date.now();
  ws.alive=true;
  const timer=setTimeout(()=>ws.close(1008,'authentication required'),5000);
  ws.on('pong',()=>{ws.alive=true;});ws.on('error',()=>{});
  ws.on('close',()=>{clearTimeout(timer);if(room)rooms.detach(room,seat,ws);});
  ws.on('message',raw=>{
    const now=Date.now();if(now-windowStart>1000){count=0;windowStart=now;}
    if(++count>65){ws.close(1008,'rate');return;}
    try{
      const m=JSON.parse(raw);
      if(room){rooms.message(room,seat,ws,m);return;}
      const auth=m?.type==='auth'&&typeof m.token==='string'&&verifyToken(m.token);
      if(!auth||auth.type!=='playground')throw Error('联机需要从 DRC Manager 登录');
      const found=rooms.get(m.room);seat=rooms.seat(found,auth.uid);
      if(seat<0)throw Error('请先加入房间');
      if(access.allowed(auth.uid,m.capability))ws.playgroundAdminAccess=m.capability;
      room=found;clearTimeout(timer);rooms.attach(room,seat,ws);
    }catch(e){rooms.send(ws,{type:'notice',message:e instanceof SyntaxError?'请求格式无效':e.message});if(!room)ws.close(1008,'auth');}
  });
});
setInterval(()=>{
  for(const ws of wss.clients){if(!ws.alive)ws.terminate();else{ws.alive=false;ws.ping();}}
},25000).unref();
module.exports=wss;
