(function(){
  function mesh({seat,mode,signal,onLink,onData}) {
    const peers=new Map();
    const allowed=to=>to!==seat&&(mode==='p2p'||to===0||seat===0)&&[0,1,2].includes(to);
    const localAddr=a=>/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|169\.254\.|f[cd][0-9a-f]{2}:|fe80:)|\.local$/i.test(a);
    const candidateOk=line=>{const a=line.trim().split(/\s+/);return mode!=='lan'||a[7]==='host'&&localAddr(a[4]||'');};
    const clean=d=>({type:d.type,sdp:d.sdp.split(/\r?\n/).filter(l=>!l.startsWith('a=candidate:')||candidateOk(l)).join('\r\n')});
    function drop(to){const p=peers.get(to);if(!p)return;peers.delete(to);p.pc.close();onLink(to,false);}
    function channel(to,p,ch){
      p.ch=ch;ch.onopen=()=>{if(peers.get(to)===p)onLink(to,true);};
      ch.onclose=()=>{if(peers.get(to)===p)drop(to);};
      ch.onmessage=e=>{if(peers.get(to)!==p||typeof e.data!=='string'||e.data.length>64000)return;try{onData(to,JSON.parse(e.data));}catch(_){};};
    }
    function create(to){
      const pc=new RTCPeerConnection({iceServers:mode==='lan'?[]:[{urls:['stun:stun.cloudflare.com:3478','stun:stun.l.google.com:19302']}]});
      const p={pc,queued:[],received:false,task:Promise.resolve()};peers.set(to,p);
      pc.ondatachannel=e=>channel(to,p,e.channel);
      pc.onicecandidate=e=>{if(peers.get(to)===p&&e.candidate&&candidateOk(e.candidate.candidate))signal(to,{candidate:{candidate:e.candidate.candidate,sdpMid:e.candidate.sdpMid,sdpMLineIndex:e.candidate.sdpMLineIndex}});};
      pc.oniceconnectionstatechange=()=>{if(peers.get(to)===p&&pc.iceConnectionState==='failed')drop(to);};
      return p;
    }
    async function description(to,p,d){await p.pc.setLocalDescription(d);if(peers.get(to)===p)signal(to,{description:clean(p.pc.localDescription)});}
    return {
      connect(to){if(!allowed(to)||seat>to||peers.has(to))return;const p=create(to);channel(to,p,p.pc.createDataChannel('doudizhu'));p.pc.createOffer().then(d=>description(to,p,d)).catch(()=>drop(to));},
      receive(to,s){
        if(!allowed(to)||!s)return;
        const existing=peers.get(to);
        if(!existing&&s.description&&s.description.type==='answer')return;
        const p=existing||create(to);
        p.task=p.task.then(async()=>{
          if(peers.get(to)!==p)return;
          if(s.description&&['offer','answer'].includes(s.description.type)){
            await p.pc.setRemoteDescription(clean(s.description));p.received=true;
            for(const c of p.queued.splice(0))await p.pc.addIceCandidate(c).catch(()=>{});
            if(s.description.type==='offer')await description(to,p,await p.pc.createAnswer());
          }else if(s.candidate&&s.candidate.candidate&&candidateOk(s.candidate.candidate)){
            if(p.received)await p.pc.addIceCandidate(s.candidate).catch(()=>{});else if(p.queued.length<100)p.queued.push(s.candidate);
          }
        }).catch(()=>{if(peers.get(to)===p)drop(to);});
      },
      send(to,m){const p=peers.get(to),ch=p&&p.ch;if(ch&&ch.readyState==='open'&&ch.bufferedAmount<128000){ch.send(JSON.stringify(m));return true;}return false;},
      open(to){const p=peers.get(to);return !!(p&&p.ch&&p.ch.readyState==='open');},
      drop, close(){for(const to of peers.keys())drop(to);}
    };
  }
  window.DDZMesh=mesh;
})();
