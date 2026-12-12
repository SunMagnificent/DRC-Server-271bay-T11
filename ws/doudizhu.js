const {allowsPlaygroundOrigin}=require('../lib/config');
const {WebSocketServer}=require('ws');
const {verifyToken}=require('../lib/auth');
const G=require('../lib/ddz-room');
const wss=new WebSocketServer({noServer:true,maxPayload:16*1024});
wss.on('connection',(ws,req)=>{
  if(!allowsPlaygroundOrigin(req.headers.origin,req.headers.host)){ws.close(1008,'origin');return;}
  let r,i;
  const timeout=setTimeout(()=>ws.close(1008,'auth'),5000);
  let count=0,start=Date.now();
  ws.on('error',()=>{});ws.on('close',()=>{clearTimeout(timeout);if(r)G.detach(r,i,ws);});
  ws.on('message',async raw=>{
    if(Date.now()-start>1000){start=Date.now();count=0;}if(++count>100){ws.close(1008,'rate');return;}
    try{
      const m=JSON.parse(raw);
      if(!r){
        const auth=m?.type==='auth'&&typeof m.token==='string'&&verifyToken(m.token);
        if(!auth||auth.type!=='playground')throw Error('请从 DRC Manager 重新登录');
        const room=G.get(m.room),seat=G.member(room,auth.uid);r=room;i=seat;clearTimeout(timeout);G.attach(r,i,ws);
      }else if(m&&typeof m.type==='string')await G.message(r,i,ws,m);
    }catch(e){G.send(ws,{type:'notice',message:e.code?'操作暂未完成':e instanceof TypeError?'请求数据无效':e.message});if(!r)ws.close(1008,'auth');}
  });
});
module.exports=wss;
