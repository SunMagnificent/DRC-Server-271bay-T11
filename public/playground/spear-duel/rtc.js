(function(){'use strict';
// Only SDP and ICE go through the room's authenticated signaling socket.
window.createSpearLink=function({signal,open,closed,message}){
 let pc,dc,epoch,timeout,watch,serial=Promise.resolve(),queued=[];
 const ready=()=>Boolean(dc&&dc.readyState==='open');
 function close(){clearTimeout(timeout);clearTimeout(watch);const channel=dc,peer=pc;dc=pc=null;epoch=null;if(channel)channel.close();if(peer)peer.close();}
 function fail(peer,reason){if(peer!==pc)return;close();closed(reason);}
 function send(msg){if(!ready()||dc.bufferedAmount>262144)return false;try{dc.send(JSON.stringify(msg));return true;}catch(_){return false;}}
 function bind(channel,peer){
   if(pc!==peer||channel.label!=='spear-duel'||dc){channel.close();return;}
   dc=channel;
   channel.onmessage=e=>{if(pc!==peer||typeof e.data!=='string'||e.data.length>32768)return;let d;try{d=JSON.parse(e.data);}catch(_){return;}if(d&&typeof d==='object')message(d);};
   const onOpen=()=>{if(dc!==channel||pc!==peer)return;clearTimeout(timeout);open();};
   channel.onopen=onOpen;if(channel.readyState==='open')onOpen();
   channel.onclose=()=>fail(peer,'点对点连接已断开，可重试直连。');
   channel.onerror=()=>fail(peer,'点对点传输失败，可重试直连。');
 }
 async function start(id,host){
   close();serial=Promise.resolve();queued=[];epoch=id;
   if(!window.RTCPeerConnection){closed('当前浏览器不支持点对点，请用服务器模式重新开房。');return;}
   let peer;
   try{
     peer=pc=new window.RTCPeerConnection({iceServers:[{urls:['stun:stun.l.google.com:19302','stun:stun.cloudflare.com:3478']} ]});
     timeout=setTimeout(()=>fail(peer,'无法建立点对点连接，可重试或用服务器模式重新开房。'),18000);
     peer.onicecandidate=({candidate:c})=>{if(c&&pc===peer)signal({type:'rtc_signal',epoch:id,payload:{type:'candidate',candidate:c.candidate,sdpMid:c.sdpMid,sdpMLineIndex:c.sdpMLineIndex}});};
     peer.onconnectionstatechange=()=>{
       if(pc!==peer)return;
       clearTimeout(watch);
       if(peer.connectionState==='failed')fail(peer,'双方网络无法直连，请重试或用服务器模式重新开房。');
       if(peer.connectionState==='disconnected')watch=setTimeout(()=>fail(peer,'点对点连接已断开，可重试直连。'),4500);
     };
     if(host){bind(peer.createDataChannel('spear-duel'),peer);await peer.setLocalDescription(await peer.createOffer());if(pc===peer)signal({type:'rtc_signal',epoch:id,payload:peer.localDescription.toJSON()});}
     else peer.ondatachannel=e=>bind(e.channel,peer);
   }catch(_){if(peer)fail(peer,'点对点初始化失败，请重试或用服务器模式重新开房。');else closed('浏览器无法启动点对点连接，请使用服务器模式。');}
 }
 function receive({epoch:id,payload:p}){
   const peer=pc;if(!peer||epoch!==id||!p)return;
   serial=serial.then(async()=>{
     if(pc!==peer)return;
     if(p.type==='candidate'){
       const {candidate,sdpMid,sdpMLineIndex}=p,c={candidate,sdpMid,sdpMLineIndex};
       if(peer.remoteDescription){try{await peer.addIceCandidate(c);}catch(_){}}
       else if(queued.length<90)queued.push(c);
       return;
     }
     await peer.setRemoteDescription(p);
     if(pc!==peer)return;
     for(const c of queued.splice(0)){try{await peer.addIceCandidate(c);}catch(_){}}
     if(p.type==='offer'&&pc===peer){await peer.setLocalDescription(await peer.createAnswer());if(pc===peer)signal({type:'rtc_signal',epoch:id,payload:peer.localDescription.toJSON()});}
   }).catch(()=>fail(peer,'点对点协商失败，可重试直连。'));
 }
 return {start,receive,close,ready,send};
};
})();
