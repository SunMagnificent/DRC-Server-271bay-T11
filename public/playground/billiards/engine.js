/* Pure, fixed-step eight-ball engine shared by browser and Node. */
(function (root, create) {
  if (typeof module === 'object' && module.exports) module.exports = create();
  else root.Billiards = create();
})(typeof window !== 'undefined' ? window : this, function () {
  'use strict';
  const W = 960, H = 480, R = 10, STEP = 1 / 120, FRAME = 1000 / 30;
  const pockets = [[5,5], [480,-3], [955,5], [5,475], [480,483], [955,475]];
  const clamp = (x,a,b) => Math.max(a,Math.min(b,x));
  const group = n => n > 0 && n < 8 ? 1 : n > 8 ? 2 : 0;
  function initial(turn = 0, seq = 0) {
    const balls = Array(16).fill(null);
    const ids = [1,10,3,11,8,12,6,5,13,2,14,4,9,7,15];
    let i=0;
    for(let row=0;row<5;row++) for(let j=0;j<=row;j++) {
      balls[ids[i++]]=[Math.round((650+row*17.38)*100)/100,240+(j-row/2)*20.08];
    }
    balls[0]=[234,240];
    return {balls,turn,seq,groups:[0,0],breaking:true,free:false,winner:null,message:'开球'};
  }
  function remaining(s,g) { return s.balls.reduce((sum,b,n)=>sum+(g && group(n)===g && !!b ? 1:0),0); }
  function legalPlace(s,p) {
    if (!Array.isArray(p)||p.length!==2||!p.every(Number.isFinite)) return false;
    const [x,y]=p;
    return x>=R&&x<=W-R&&y>=R&&y<=H-R&&pockets.every(([a,b])=>Math.hypot(x-a,y-b)>25)
      &&s.balls.every((b,n)=>!b||!n||Math.hypot(x-b[0],y-b[1])>=2*R+0.15);
  }
  function adjudicate(s, balls, first, rail, sunk, off = []) {
    const next=1-s.turn, own=s.groups[s.turn];
    const blackTarget=own ? !remaining(s,own) : !remaining(s,1)&&!remaining(s,2);
    const foul=off.includes(0)?'白球跳出台面':sunk.includes(0)?'白球落袋':off.length?'目标球跳出台面':!first?'未碰到目标球':
      (blackTarget?first!==8:own?group(first)!==own:first===8)?'先碰错球':
      !rail&&!sunk.some(n=>n>0)?'碰球后无球入袋或碰库':'';
    if (s.breaking&&sunk.includes(8)) return {...initial(s.turn,s.seq+1),message:'开球进黑 8，重新摆球'};
    // Return any ordinary object ball that leaves the table; never count it as pocketed.
    for (const n of off) if(n!==0&&n!==8) {
      const base={balls}; let spot;
      for(let row=0;row<20&&!spot;row++) for(let i=0;i<46&&!spot;i++) {
        const x=650+(i%2?1:-1)*Math.ceil(i/2)*24,y=240+(row%2?1:-1)*Math.ceil(row/2)*24;
        if(legalPlace(base,[x,y]))spot=[x,y];
      }
      balls[n]=spot||s.balls[n];
    }
    const result={balls,turn:s.turn,seq:s.seq+1,groups:[...s.groups],breaking:false,free:false,winner:null,message:''};
    if(off.includes(8)) {result.winner=next;result.message='黑 8 跳出台面，判负';}
    else if(sunk.includes(8)) {
      const lost=!!foul||!blackTarget;
      result.winner=lost?next:s.turn;
      result.message=lost?(foul?`${foul}，黑 8 犯规判负`:'提前打进黑 8'):'合法打进黑 8';
    } else if(foul) {
      result.turn=next; result.free=true; result.balls[0]=null; result.message=`${foul}，对手自由球`;
    } else {
      const kinds=new Set(sunk.map(group).filter(Boolean));
      if(!s.breaking&&!own&&kinds.size===1) {
        const g=[...kinds][0]; result.groups[s.turn]=g; result.groups[next]=3-g;
      }
      const keep=s.breaking||!own?kinds.size>0:kinds.has(own);
      if(!keep) result.turn=next;
      result.message=keep?'进球，继续击球':'换人';
    }
    return result;
  }
  function cueInput(input) {
    const type=input.technique===undefined?'flat':input.technique;
    const side=input.side===undefined?0:input.side, spin=input.spin===undefined?0:input.spin;
    if(!['flat','jump','masse'].includes(type)||!Number.isFinite(side)||!Number.isFinite(spin)||Math.hypot(side,spin)>1.000001)
      throw Error('杆法或击球点无效');
    return {type,side,spin};
  }
  const rounded=x=>Math.round(x*100)/100;
  function strike(s,input,record=true,preview=false) {
    if (!s||s.winner!==null||!input||input.seq!==s.seq||!Number.isFinite(input.angle)||Math.abs(input.angle)>Math.PI*2||
      !Number.isFinite(input.power)||input.power<0.05||input.power>1) throw Error('击球参数无效');
    const {type,side,spin}=cueInput(input),cue=s.free?input.place:s.balls[0];
    if (!cue||(s.free&&!legalPlace(s,cue))) throw Error('请在有效位置摆放白球');
    const power=input.power, speed=(120+950*power)*(type==='masse' ? .62:type==='jump' ? .78:1);
    const heading=input.angle-(type==='flat'?side*.025:0);
    const balls=s.balls.map((b,n)=>n?(b&&[...b,0,0,0,0,0,0]):[...cue,Math.cos(heading)*speed,Math.sin(heading)*speed,0,
      type==='jump'?145+420*power:0,side,spin]);
    const frames=[], sunk=[], off=[];
    const snap=()=>balls.map(b=>b&&[rounded(b[0]),rounded(b[1])]);
    const frame=()=>balls.map(b=>b&&[rounded(b[0]),rounded(b[1]),rounded(b[4])]);
    if(record) frames.push(frame());
    let first=0, rail=false, tick=0;
    for (;tick<(preview?84:1080);) {
      tick++;
      for(let i=0;i<16;i++) {
        const b=balls[i]; if(!b) continue;
        if (b[4]>0||b[5]>0) {
          b[4]+=b[5]*STEP;b[5]-=2800*STEP;
          if(b[4]<=0){b[4]=0;b[5]=b[5]<-75?-b[5]*.24:0;b[2]*=.85;b[3]*=.85;}
        }
        if(i===0&&type==='masse'&&!first&&b[4]===0) {
          const turn=b[6]*3.6*STEP*Math.max(0,1-tick/160),vx=b[2],vy=b[3];
          b[2]=vx*Math.cos(turn)-vy*Math.sin(turn);b[3]=vx*Math.sin(turn)+vy*Math.cos(turn);
        }
        b[0]+=b[2]*STEP; b[1]+=b[3]*STEP;
        const [x,y]=b;
        if(b[4]<=5&&pockets.some(([px,py])=>(x-px)**2+(y-py)**2<22**2)) {balls[i]=null;sunk.push(i);continue;}
        const railX=x<R||x>W-R,railY=y<R||y>H-R;
        if((railX||railY)&&b[4]>21){balls[i]=null;off.push(i);continue;}
        if(railX) {b[0]=clamp(x,R,W-R);if(x<R?b[2]<0:b[2]>0){b[3]+=Math.sign(b[2])*Math.abs(b[2])*b[6]*.29;b[2]*=-.81;b[6]*=.64;if(first)rail=true;}}
        if(railY) {b[1]=clamp(y,R,H-R);if(y<R?b[3]<0:b[3]>0){b[2]-=Math.sign(b[3])*Math.abs(b[3])*b[6]*.29;b[3]*=-.81;b[6]*=.64;if(first)rail=true;}}
        const mag=Math.hypot(b[2],b[3]), k=mag>5?(b[4]>0 ? .998:Math.max(0,1-(111*STEP/mag+0.15*STEP))):0;
        b[2]*=k;b[3]*=k;b[6]*=.997;b[7]*=.998;
      }
      for(let pass=0;pass<2;pass++) for(let i=0;i<16;i++) {
        const a=balls[i]; if(!a) continue;
        for(let j=i+1;j<16;j++) {
          const b=balls[j]; if(!b) continue;
          const dx=b[0]-a[0],dy=b[1]-a[1],dz=b[4]-a[4],q=dx*dx+dy*dy+dz*dz;
          if(q>=4*R*R) continue;
          const d=Math.sqrt(q),nx=d?dx/d:1,ny=d?dy/d:0,nz=d?dz/d:0,push=(2*R-d)*0.5;
          a[0]-=nx*push; a[1]-=ny*push; b[0]+=nx*push; b[1]+=ny*push;
          if(a[4]>0)a[4]=Math.max(0,a[4]-nz*push);
          if(b[4]>0)b[4]=Math.max(0,b[4]+nz*push);
          const rel=(a[2]-b[2])*nx+(a[3]-b[3])*ny+(a[5]-b[5])*nz;
          if(rel<=0) continue;
          const cueContact=!i&&!first;
          if(cueContact) first=j;
          const force=.975*rel;
          a[2]-=force*nx;a[3]-=force*ny;b[2]+=force*nx;b[3]+=force*ny;
          if(a[4]>0||force*nz<0)a[5]-=force*nz*.65;
          if(b[4]>0||force*nz>0)b[5]+=force*nz*.65;
          if(cueContact){
            const kick=a[7]*force*.57,throwSide=a[6]*force*.085;
            a[2]+=nx*kick;a[3]+=ny*kick;a[7]=0;
            b[2]-=ny*throwSide;b[3]+=nx*throwSide;
          }
        }
      }
      if(record&&tick%4===0) frames.push(frame());
      if(preview&&(first||!balls[0]))break;
      if(!balls.some(b=>b&&(b[2]||b[3]||b[4]||b[5]>0))) break;
    }
    const end=snap();
    if(record&&tick%4!==0) frames.push(frame());
    return {state:preview?s:adjudicate(s,end,first,rail,sunk,off),frames,duration:Math.ceil(tick/4)*FRAME,first,sunk,off};
  }
  function aim(s,cue,angle) {
    const vx=Math.cos(angle),vy=Math.sin(angle);
    let dist=Math.min(560, vx>0?(W-R-cue[0])/vx:vx<0?(R-cue[0])/vx:Infinity,
      vy>0?(H-R-cue[1])/vy:vy<0?(R-cue[1])/vy:Infinity);
    let target=null;
    for(let i=1;i<16;i++) {
      const b=s.balls[i]; if(!b)continue;
      const x=b[0]-cue[0],y=b[1]-cue[1],dot=x*vx+y*vy,off=x*x+y*y-dot*dot;
      if(dot<=0||off>=4*R*R) continue;
      const hit=dot-Math.sqrt(4*R*R-off);
      if(hit>=-0.001&&hit<dist) {dist=Math.max(0,hit);target=b;}
    }
    return {point:[cue[0]+vx*dist,cue[1]+vy*dist],target};
  }
  // Scripted practice shot: choose a rules-legal target and animate it into a pocket.
  function assisted(s,input,tracking=false) {
    if(!s||s.winner!==null||!input||input.seq!==s.seq)throw Error('当前不能击球');
    const cue=s.free?input.place:s.balls[0];
    if(!cue||s.free&&!legalPlace(s,cue))throw Error('请在有效位置摆放白球');
    const own=s.groups[s.turn],targets=s.balls.map((b,n)=>b&&group(n)&&(!own||group(n)===own)?n:0).filter(Boolean);
    if(!targets.length&&s.balls[8])targets.push(8);
    if(!targets.length)throw Error('没有合法目标球');
    let best=null;
    for(const n of targets)for(const pocket of pockets){
      const b=s.balls[n],dx=pocket[0]-b[0],dy=pocket[1]-b[1],len=Math.hypot(dx,dy)||1;
      const stop=[clamp(b[0]-dx/len*2*R,R,W-R),clamp(b[1]-dy/len*2*R,R,H-R)];
      const ax=stop[0]-cue[0],ay=stop[1]-cue[1],along=Math.hypot(ax,ay)||1;
      function obstruction(a,z){const sx=z[0]-a[0],sy=z[1]-a[1],l=sx*sx+sy*sy||1;
        return s.balls.reduce((sum,p,i)=>{if(!p||!i||i===n)return sum;const t=clamp(((p[0]-a[0])*sx+(p[1]-a[1])*sy)/l,0,1);return sum+(Math.hypot(p[0]-a[0]-t*sx,p[1]-a[1]-t*sy)<2*R?340:0);},0);}
      const cost=len+along*.7+obstruction(cue,stop)+obstruction(b,pocket)+150*(1-(ax*dx+ay*dy)/along/len);
      if(!best||cost<best.cost)best={n,pocket,stop,cost};
    }
    const {n,pocket,stop}=best,ball=s.balls[n],frames=[];
    // Tracking follows the requested aim to a rail, reflects, then steers toward the contact point.
    const path=[cue];
    if(tracking){
      let a=Number.isFinite(input.angle)?input.angle:0,x=cue[0],y=cue[1];
      for(let j=0;j<2;j++){
        const vx=Math.cos(a),vy=Math.sin(a),tx=vx>1e-6?(W-R-x)/vx:vx< -1e-6?(R-x)/vx:Infinity,
          ty=vy>1e-6?(H-R-y)/vy:vy< -1e-6?(R-y)/vy:Infinity,t=Math.min(tx,ty);
        x=clamp(x+vx*t,R,W-R);y=clamp(y+vy*t,R,H-R);path.push([x,y]);
        a=Math.atan2(ty<=tx?-vy:vy,tx<=ty?-vx:vx);
      }
      const dx=Math.cos(a),dy=Math.sin(a);
      path.push([clamp(x+dx*90,R,W-R),clamp(y+dy*90,R,H-R)]);
    }
    path.push(stop);
    const lengths=path.slice(1).map((p,i)=>Math.hypot(p[0]-path[i][0],p[1]-path[i][1]));
    const distance=lengths.reduce((a,b)=>a+b,0);
    function along(t){
      let d=distance*t;
      for(let i=0;i<lengths.length;i++){
        const len=lengths[i];if(d<=len||i===lengths.length-1)return moving(path[i],path[i+1],len?clamp(d/len,0,1):1);
        d-=len;
      }
      return [...stop,0];
    }
    const moving=(a,b,t)=>[rounded(a[0]+(b[0]-a[0])*t),rounded(a[1]+(b[1]-a[1])*t),0];
    const approach=clamp(Math.ceil(distance/22),9,tracking?85:38);
    const roll=clamp(Math.ceil(Math.hypot(pocket[0]-ball[0],pocket[1]-ball[1])/18),10,40);
    for(let i=0;i<=approach+roll;i++){
      const time=clamp((i-approach)/roll,0,1);
      const f=s.balls.map(b=>b&&[b[0],b[1],0]);f[0]=along(Math.min(i/approach,1));
      f[n]=time===1?null:moving(ball,pocket,1-(1-time)**1.4);frames.push(f);
    }
    const end=s.balls.map(b=>b&&[...b]);end[n]=null;
    end[0]=legalPlace({balls:end},stop)?stop:cue;
    return {state:adjudicate(s,end,n,false,[n]),frames,duration:(frames.length-1)*FRAME};
  }
  function adjustCount(s,g,delta){
    if(!s||s.winner!==null||![1,2].includes(g)||![-1,1].includes(delta))throw Error('不能调整球数');
    const ids=g===1?[1,2,3,4,5,6,7]:[9,10,11,12,13,14,15];
    const balls=s.balls.slice(),n=ids.find(i=>delta>0?!balls[i]:!!balls[i]);
    if(!n)throw Error(delta>0?'已达到该花色上限':'该花色已经没有球');
    if(delta<0){
      // Keep at least one object ball on an open table so the first shot can assign groups.
      if(!s.groups[0]&&remaining(s,1)+remaining(s,2)<=1)throw Error('未分组时至少保留一颗花色球');
      balls[n]=null;
    }else{
      let found;
      for(let y=49;y<H-30&&!found;y+=24)for(let x=565;x<W-30&&!found;x+=24){
        if(legalPlace({balls},[x,y])&&(!balls[0]||Math.hypot(x-balls[0][0],y-balls[0][1])>2*R+.15))found=[x,y];
      }
      if(!found)throw Error('台面没有可用的摆球位置');
      balls[n]=found;
    }
    return {...s,balls,seq:s.seq+1};
  }
  return {W,H,R,FRAME,pockets,initial,group,remaining,legalPlace,adjudicate,strike,aim,assisted,adjustCount};
});
