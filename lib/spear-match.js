'use strict';
const {groundAt,obstaclesAt,blocksShot,movementBounds,mapSequence,windAcceleration,hitsPendulum,freshWalls,wallAt,wallMessage,GATE_ARMED_MESSAGE,GATE_BLOCKED_MESSAGE,freshGates,gateContact,settleGate}=require('./spear-maps');
// SPEAR_ENGINE_BEGIN
const G=610,DT=1/120;
// Coordinates match the canvas game. The server alone decides the outcome.
const standing=[[-9,-16,6,12,'腿部',15], [9,-16,6,12,'腿部',15], [-10,-4,9,4,'脚部',10], [12,-4,9,4,'脚部',10], [-17,-35,6,10,'手臂',20], [0,-36,15,17,'身体',30], [17,-41,8,6,'手臂',20], [1,-64,16,15,'头部',45]];
const prone=[[-29,-9,15,5,'腿部',15], [-24,-7,17,5,'腿部',15], [-43,-6,8,4,'脚部',10], [-38,-4,8,4,'脚部',10], [10,-9,12,5,'手臂',20], [-7,-13,21,10,'身体',30], [26,-6,15,5,'手臂',20], [23,-18,12,11,'头部',45]];
function terrain(s) {
    const p=groundAt(s.map,s.round);
    return x=>{for(let j=1;j<p.length;j++){const [a,b]=p[j-1],[c,d]=p[j];if(x<=c)return b+(d-b)*(Math.max(a,x)-a)/(c-a);}return p[p.length-1][1];};
}
function defaults(){return {size:1,shield:false,guide:false};}
function create(mapMode){const maps=mapSequence(mapMode);return {map:maps[0],mapMode:maps.length===1?maps[0]:mapMode,maps,round:1,walls:freshWalls(maps[0]),gates:freshGates(maps[0]),turn:0,hp:[100,100],score:[0,0],xx:[112,848],stance:[0,0],phase:'ready',shot:null,hit:null,message:'',seq:0,mods:[defaults(),defaults()]};}
function parts(p){return p===2?prone:p===1?standing.map(([x,y,a,b,...rest])=>[x*1.06,y*.70,a*1.06,b*.70,...rest]):standing;}
function scaledParts(s,i){const size=s.mods[i].size;return parts(s.stance[i]).map(([x,y,a,b,...rest])=>[x*size,y*size,a*size,b*size,...rest]);}
function foot(s,i,yAt){const x=s.xx[i],d=i?-1:1;let y=yAt(x);if(s.stance[i]===2)for(const [u,v,a,b] of scaledParts(s,i))for(const f of [-.85,-.5,0,.5,.85])y=Math.min(y,yAt(x+(u+a*f)*d)-v-b*Math.sqrt(1-f*f));return y;}
function calculate(s,vx,vy,arenaTime=0){
    const i=s.turn,o=1-i,p=s.stance[i],size=s.mods[i].size,yAt=terrain(s),x0=s.xx[i]+(i?-1:1)*[25,26.5,44][p]*size,y0=foot(s,i,yAt)-[49,34,20][p]*size;
    const obstacles=obstaclesAt(s.map),sign=o?-1:1,px=s.xx[o],py=foot(s,o,yAt),targets=scaledParts(s,o);
    if(s.mods[i].guide){
        const [hx,hy,,,label,damage]=targets[7],x=px+hx*sign,y=py+hy,seconds=Math.max(.55,Math.abs(x-x0)/780),arch=560;
        return {shot:{x0,y0,vx:(x-x0)/seconds,vy:(y-y0-arch)/seconds,x,y,seconds,arch},label,damage};
    }
    let x=x0,y=y0,v=vy,u0=vx;
    const path=s.map===6?[[0,x0,y0]]:null;
    function result(shot,fields){if(path){path.push([shot.seconds,shot.x,shot.y]);shot.path=path;}return {shot,...fields};}
    for(let j=0;j<420;j++){
        const ax=windAcceleration(s.map,s.round,x),dx=u0*DT+ax*DT*DT/2,dy=v*DT+G*DT*DT/2,k=Math.max(1,Math.ceil(Math.hypot(dx,dy)/1.2));
        for(let n=1;n<=k;n++){
            const t=n/k,u=x+dx*t,w=y+dy*t;
            const shot={x0,y0,vx,vy,x:u,y:w,seconds:(j+t)*DT};
            if(u<0||u>960)return result(shot,{message:'飞出场地 · 换手'});
            if(w>=yAt(u)||blocksShot(obstacles,u,w))return result(shot,{message:'撞到地形 · 换手'});
            const wall=wallAt(s.map,s.walls,u,w);
            if(wall!==-1)return result(shot,{wall});
            const gate=gateContact(s.map,s.gates[i],u,w);
            if(gate)return result(shot,{gate,message:gate==='switch'?GATE_ARMED_MESSAGE:GATE_BLOCKED_MESSAGE});
            if(hitsPendulum(s.map,arenaTime+shot.seconds,u,w))return result(shot,{message:'撞到钟摆 · 换手'});
            if(w>440)return result(shot,{message:'落入峡谷 · 换手'});
            if(Math.abs(u-px)<53*s.mods[o].size)for(let l=targets.length-1;l>=0;l--){const [a,b,rx,ry,label,damage]=targets[l];if(((u-px-a*sign)/rx)**2+((w-py-b)/ry)**2<=1)return result(shot,{label,damage});}
        }
        x+=dx;y+=dy;v+=G*DT;u0+=ax*DT;
        if(path&&(j+1)%4===0&&j+1<420)path.push([(j+1)*DT,x,y]);
    }
    return result({x0,y0,vx,vy,x,y,seconds:420*DT},{message:'投掷结束 · 换手'});
}
function validThrow(vx,vy){return Number.isFinite(vx)&&Number.isFinite(vy)&&Math.hypot(vx,vy)>0&&Math.hypot(vx,vy)<=924.001;}
function impact(s,out){
    const {shot,label,damage:base}=out;let {message}=out,scored=false;
    if(out.wall!==undefined){
        s.walls=s.walls.slice();
        message=wallMessage(out.wall,--s.walls[out.wall]);
    }
    s.gates=settleGate(s.map,s.gates,s.turn,out.gate);
    const damage=s.mods[1-s.turn].shield?Math.ceil(base/2):base;
    if(damage){const i=1-s.turn;s.hp[i]=Math.max(0,s.hp[i]-damage);scored=s.hp[i]===0;if(scored)s.score[s.turn]++;s.hit={x:shot.x,y:shot.y,label:label+' −'+damage};}
    s.phase='pause';s.message=damage?(scored?'得 1 分 · ':'命中')+s.hit.label:message;
    return {scored,head:label==='头部',delay:scored?1200:damage?950:650};
}
function rewardRange(s){const i=s.turn,x=s.xx[i],[lo,hi]=movementBounds(s.map,i);return [Math.max(lo,x-100),Math.min(hi,x+100)];}
function next(s){s.turn=1-s.turn;s.phase='ready';s.message='';}
function advance(s,out){
    s.shot=s.hit=null;s.message='';
    if(out.scored){if(s.score[s.turn]===3){s.phase='won';return;}s.round++;s.map=s.maps[(s.round-1)%s.maps.length];s.walls=freshWalls(s.map);s.gates=freshGates(s.map);s.hp=[100,100];s.xx=[112,848];s.stance=[0,0];}
    if(out.head){s.phase='reward';return;}next(s);
}
function reward(s,x,pose){const [a,b]=rewardRange(s);if(!Number.isInteger(x)||x<a||x>b||![0,1,2].includes(pose))return false;s.xx[s.turn]=x;s.stance[s.turn]=pose;next(s);return true;}
function debugSet(s,player,size,shield,guide){
    if(![0,1].includes(player)||![.65,1,1.45].includes(size)||typeof shield!=='boolean'||typeof guide!=='boolean')return false;
    s.mods[player]={size,shield,guide};return true;
}
// SPEAR_ENGINE_END
module.exports={create,debugSet,calculate,validThrow,impact,advance,rewardRange,reward};
