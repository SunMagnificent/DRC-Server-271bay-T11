'use strict';
// SPEAR_MAPS_BEGIN — keep this block in both standalone HTML pages.
const MAP_NAMES=['训练草地','破墙土丘','错层峡谷','双塔闸桥','断桥遗迹','潮汐礁滩','风车谷','钟摆工坊'];
const ROTATION=-1;
function groundAt(m,r){
    switch(m){
    case 0:return [[0,360],[960,360]];
    case 2:{const a=r%2?296:366,b=r%2?366:296;return [[0,a],[254,a],[275,a+9],[291,445],[670,445],[689,b+9],[710,b],[960,b]];}
    case 3:return [[0,352],[233,352],[241,282],[268,282],[290,445],[670,445],[692,282],[719,282],[727,352],[960,352]];
    case 4:return [[0,377],[247,377],[319,365],[380,371],[584,372],[668,359],[723,377],[960,377]];
    case 5:return r%2
        ?[[0,366],[190,366],[268,385],[303,410],[358,380],[422,300],[455,280],[505,285],[556,320],[607,399],[676,407],[735,366],[960,366]]
        :[[0,342],[200,342],[245,355],[310,414],[650,414],[704,361],[760,342],[960,342]];
    case 6:return [[0,355],[188,355],[267,378],[331,407],[615,405],[697,382],[772,355],[960,355]];
    case 7:return [[0,370],[208,370],[296,384],[654,384],[751,370],[960,370]];
    default:return [[0,360],[314,360],[402,347],[463,337],[497,337],[558,347],[646,360],[960,360]];
    }
}
const BRIDGE_SPANS=[[322,162,435,207],[525,187,638,231]];
const WALL_HP=2;
const BREAK_WALLS=[[284,224,314,360],[646,224,676,360]];
function freshWalls(m){return m===1?[WALL_HP,WALL_HP]:[];}
function wallAt(m,walls,x,y){return m===1?BREAK_WALLS.findIndex(([l,t,r,b],i)=>walls[i]>0&&x>=l&&x<=r&&y>=t&&y<=b):-1;}
function wallMessage(wall,hp){return (wall===0?'红方':'蓝方')+(hp?'掩体剩 '+hp+' 次 · 换手':'掩体已碎 · 此处低抛路线打开 · 换手');}
const TOWER_GATE=[466,176,494,440];
const GATE_SWITCH=[480,148,15];
const GATE_ARMED_MESSAGE='命中开关 · 自己下次投掷开闸 · 换手';
const GATE_BLOCKED_MESSAGE='闸门挡住飞矛 · 可打开关或高抛 · 换手';
function freshGates(m){return m===3?[false,false]:[];}
function gateContact(m,open,x,y){
    if(m!==3||open)return null;
    const [sx,sy,rad]=GATE_SWITCH;
    if((x-sx)**2+(y-sy)**2<=rad**2)return 'switch';
    const [l,t,r,b]=TOWER_GATE;
    return x>=l&&x<=r&&y>=t&&y<=b?'gate':null;
}
function settleGate(m,gates,i,contact){
    if(m!==3)return gates;
    const next=gates.slice();next[i]=contact==='switch';return next;
}
function obstaclesAt(m){return m===4?BRIDGE_SPANS:[];}
function blocksShot(obstacles,x,y){return obstacles.some(([l,t,r,b])=>x>=l&&x<=r&&y>=t&&y<=b);}
function movementBounds(m,i){const edge=m===1?198:m===3?164:m===2?228:m>=4?170:430;return i?[960-edge,906]:[54,edge];}
function mapLabel(m,r){return MAP_NAMES[m]+(m===5?(r%2?' · 退潮':' · 涨潮'):m===6?(r%2?' · 风 →':' · 风 ←'):'');}
const WIND_LEFT=332,WIND_RIGHT=628;
function windAcceleration(m,r,x){return m===6&&x>=WIND_LEFT&&x<=WIND_RIGHT?(r%2?365:-365):0;}
function pendulum(t){const a=.84*Math.sin(t*2.45);return [480+171*Math.sin(a),103+171*Math.cos(a)];}
function hitsPendulum(m,t,x,y){if(m!==7)return false;const [a,b]=pendulum(t);return Math.abs(x-a)<=25&&Math.abs(y-b)<=32;}
function mapSequence(mode){
    if(mode!==ROTATION)return [Number.isInteger(mode)&&mode>=0&&mode<MAP_NAMES.length?mode:1];
    const maps=MAP_NAMES.map((_,i)=>i);
    for(let i=maps.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[maps[i],maps[j]]=[maps[j],maps[i]];}
    return maps;
}
// SPEAR_MAPS_END
module.exports={MAP_NAMES,ROTATION,groundAt,obstaclesAt,blocksShot,movementBounds,mapLabel,mapSequence,windAcceleration,pendulum,hitsPendulum,WALL_HP,BREAK_WALLS,freshWalls,wallAt,wallMessage,TOWER_GATE,GATE_SWITCH,GATE_ARMED_MESSAGE,GATE_BLOCKED_MESSAGE,freshGates,gateContact,settleGate};
