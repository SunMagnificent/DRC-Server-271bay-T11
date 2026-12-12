'use strict';
const {allowsPlaygroundOrigin}=require('../lib/config');
const WebSocket=require('ws');
const {createHash,timingSafeEqual,randomUUID}=require('node:crypto');
const digest=value=>createHash('sha256').update(value).digest();
const debugKey=process.env.SPEAR_DEBUG_PASSWORD ? digest(process.env.SPEAR_DEBUG_PASSWORD) : null;
const {verifyToken}=require('../lib/auth');
const {pool}=require('../db');
const {createSpearSession}=require('../lib/spear-session');
const {MAP_NAMES,ROTATION}=require('../lib/spear-maps');
const spearWss=new WebSocket.Server({noServer:true,maxPayload:16384});
const rooms=new Map();
function send(ws,data){if(ws?.readyState===WebSocket.OPEN)ws.send(JSON.stringify(data));}
function reject(ws,message,code=4403){send(ws,{type:'error',message});ws.close(code);}
function connections(room){return room.clients.map(c=>c?.readyState===WebSocket.OPEN);}
function snapshot(room){
    const connected=connections(room);
    if(!room.started){
        room.clients.forEach((ws,player)=>send(ws,{type:'lobby',player,players:room.players,connected,guestReady:room.guestReady,map:room.map,transport:room.transport}));return;
    }
    if(room.transport==='p2p'){
        room.clients.forEach((ws,player)=>send(ws,{type:'rtc_meta',player,players:room.players,map:room.map,available:connected.every(Boolean)}));return;
    }
    const state=room.session.snapshot();
    room.clients.forEach((ws,player)=>send(ws,{type:'state',player,players:room.players,connected,state}));
}
function pair(room){
    if(!connections(room).every(Boolean))return;
    room.epoch=randomUUID();room.pairedAt=Date.now();
    room.clients.forEach(ws=>send(ws,{type:'rtc_pair',epoch:room.epoch}));
}
function forwardSignal(room,index,msg){
    if(!room.epoch||msg.epoch!==room.epoch||!connections(room).every(Boolean))return;
    const p=msg.payload;if(!p||typeof p!=='object')return;
    let payload;
    if((index===0&&p.type==='offer'||index===1&&p.type==='answer')&&typeof p.sdp==='string'&&p.sdp.length<=11000)payload={type:p.type,sdp:p.sdp};
    if(p.type==='candidate'&&typeof p.candidate==='string'&&p.candidate.length<=1200&&typeof p.sdpMid==='string'&&p.sdpMid.length<=32&&p.sdpMLineIndex===0)payload={type:p.type,candidate:p.candidate,sdpMid:p.sdpMid,sdpMLineIndex:p.sdpMLineIndex};
    if(payload)send(room.clients[1-index],{type:'rtc_signal',epoch:room.epoch,payload});
}
function registerSpearWs(){
    spearWss.on('connection',(ws,req)=>{
        if(!allowsPlaygroundOrigin(req.headers.origin,req.headers.host)){ws.close(4403);return;}
        let room,index=-1,working=false,lastAction=0,active=true,pong=true,expires=0,debug=false,failedKeys=0,lastTry=-Infinity,signalCount=0,signalWindow=0,lastClock=0,lastLobby=0;
        const authTimeout=setTimeout(()=>reject(ws,'连接授权超时',4401),5000);authTimeout.unref();
        const heartbeat=setInterval(()=>{if(!pong)return ws.terminate();if(expires&&Date.now()>expires)return reject(ws,'会话已过期，请重新进入',4401);pong=false;ws.ping();},25000);heartbeat.unref();
        ws.on('pong',()=>{pong=true;});
        function leave(){if(!active)return;active=false;clearTimeout(authTimeout);clearInterval(heartbeat);if(room&&room.clients[index]===ws){room.clients[index]=null;if(index===1&&!room.started)room.guestReady=false;snapshot(room);}}
        ws.on('close',leave);ws.on('error',leave);
        ws.on('message',async raw=>{
            let msg;try{msg=JSON.parse(raw.toString());}catch{return;}
            if(!msg||typeof msg!=='object'||!active)return;
            if(room){
                const now=Date.now();if(room.clients[index]!==ws)return;
                if(!room.started){
                    if(msg.type!=='lobby_start'){if(now-lastLobby<80)return snapshot(room);lastLobby=now;}
                    const deny=message=>{snapshot(room);send(ws,{type:'notice',message});};
                    if(msg.type==='lobby_ready'&&index===1&&typeof msg.ready==='boolean')room.guestReady=msg.ready;
                    else if(msg.type==='lobby_config'&&index===0){
                        const {map,transport}=msg;
                        if((map!==ROTATION&&(!Number.isInteger(map)||map<0||map>=MAP_NAMES.length))||(transport!=='server'&&transport!=='p2p'))return deny('房间设置无效');
                        room.map=map;room.transport=transport;
                    }else if(msg.type==='lobby_start'&&index===0){
                        if(!room.guestReady||!connections(room).every(Boolean))return deny('好友在线并准备后才能开始');
                        room.started=true;
                        if(room.transport==='server')room.session=createSpearSession(room.map,()=>snapshot(room));
                        snapshot(room);if(room.transport==='p2p')pair(room);return;
                    }else return deny('目前不能执行此操作');
                    snapshot(room);return;
                }
                if(msg.type==='clock'){
                    if(room.session&&now-lastClock>=1000){lastClock=now;send(ws,{type:'clock',arenaTime:performance.now()/1000});}return;
                }
                if(msg.type==='rtc_signal'||msg.type==='rtc_retry'){
                    if(room.transport!=='p2p')return;
                    if(now-signalWindow>10000){signalWindow=now;signalCount=0;}
                    if(++signalCount>90)return;
                    if(msg.type==='rtc_signal')forwardSignal(room,index,msg);
                    else if(now-room.pairedAt>=2500)pair(room);
                    return;
                }
                if(msg.type==='debug_auth'){
                    if(debug)return send(ws,{type:'debug_result',unlocked:true});
                    if(failedKeys>=5)return send(ws,{type:'debug_result',message:'尝试次数过多，请重新进入房间'});
                    if(now-lastTry<700)return send(ws,{type:'debug_result',message:'请稍后再试'});
                    lastTry=now;
                    if(debugKey&&typeof msg.key==='string'&&msg.key.length<=128&&timingSafeEqual(debugKey,digest(msg.key))){debug=true;return send(ws,{type:'debug_result',unlocked:true});}
                    failedKeys++;return send(ws,{type:'debug_result',message:'密码不正确'});
                }
                if(msg.type==='debug_set'){
                    if(!debug)return send(ws,{type:'debug_result',message:'请先解锁调试功能'});
                    if(now-lastAction<120)return send(ws,{type:'debug_result',message:'请稍后再试'});
                    lastAction=now;
                    if(room.transport==='p2p'){
                        if(!connections(room).every(Boolean))return send(ws,{type:'debug_result',message:'调试设置需要双方连接信令服务'});
                        const {player,size,shield,guide}=msg;
                        send(room.clients[0],{type:'rtc_debug',player,size,shield,guide,from:index});return;
                    }
                    return send(ws,{type:'debug_result',...room.session.setMod(msg)});
                }
                if(room.transport==='p2p'||now-lastAction<120)return;lastAction=now;
                if(!connections(room).every(Boolean)||!room.session.play(index,msg)){send(ws,{type:'notice',message:'当前不能执行该操作'});snapshot(room);}return;
            }
            if(working)return;working=true;
            const user=typeof msg.token==='string'?verifyToken(msg.token):null;
            if(msg.type!=='auth'||user?.type!=='playground'||typeof msg.room!=='string'||!/^[A-Z0-9]{6,16}$/.test(msg.room))return reject(ws,'登录已过期或房间码无效',4401);
            try{
                const [rows]=await pool.query(`SELECT m.host_user_id,m.guest_user_id,m.questions_json,UNIX_TIMESTAMP(DATE_ADD(m.created_at,INTERVAL 2 HOUR))*1000 AS expires,h.username AS host,g.username AS guest
                    FROM playground_matches m JOIN users h ON h.id=m.host_user_id AND h.is_active=TRUE LEFT JOIN users g ON g.id=m.guest_user_id AND g.is_active=TRUE
                    WHERE m.room_id=? AND m.game_type='spear_duel' AND m.created_at>DATE_SUB(NOW(),INTERVAL 2 HOUR) AND m.status IN ('waiting','started')`,[msg.room]);
                if(!active||ws.readyState!==WebSocket.OPEN)return;
                const row=rows[0];
                if(!row||(Number(row.host_user_id)!==Number(user.uid)&&(!row.guest||Number(row.guest_user_id)!==Number(user.uid))))return reject(ws,'你未加入该房间，或房间已过期');
                index=Number(row.host_user_id)===Number(user.uid)?0:1;
                room=rooms.get(msg.room);
                if(!room){
                    const {map,transport}=JSON.parse(row.questions_json);
                    room={map,transport:transport==='p2p'?'p2p':'server',clients:[null,null],players:[row.host,row.guest],expires:Number(row.expires),pairedAt:0,started:false,guestReady:false};
                    rooms.set(msg.room,room);
                }
                room.players[index]=index===0?row.host:row.guest;if(row.guest)room.players[1]=row.guest;
                clearTimeout(authTimeout);expires=Math.min(Number(row.expires),user.exp||Infinity);
                const previous=room.clients[index];if(index===1&&!room.started)room.guestReady=false;room.clients[index]=ws;if(previous&&previous!==ws)reject(previous,'此账号已在另一页面连接',4409);
                snapshot(room);if(room.started&&room.transport==='p2p')pair(room);
            }catch(error){console.error('spear duel auth error:',error.message);reject(ws,'暂时无法连接飞矛房间',1011);}
        });
    });
    setInterval(()=>{for(const [id,r] of rooms)if(Date.now()>r.expires){r.session?.close();r.clients.forEach(ws=>{if(ws)reject(ws,'房间已过期');});rooms.delete(id);}},30000).unref();
}
module.exports={spearWss,registerSpearWs};
