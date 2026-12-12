'use strict';
const {requirePlayground}=require('../lib/auth');
const rooms=require('../lib/billiards-room');
module.exports=app=>{
  const root='/api/playground/billiards/rooms';
  function post(path,fn){app.post(root+path,requirePlayground,(req,res)=>{
    res.set('Cache-Control','no-store');
    try{res.json({success:true,...fn(req)});}catch(e){res.status(400).json({success:false,message:e.message});}
  });}
  post('',req=>({roomId:rooms.create(req.user,req.body?.mode)}));
  post('/:roomId/join',req=>{
    const room=rooms.get(req.params.roomId);
    return {roomId:room.id,seat:rooms.join(room,req.user)};
  });
};
