'use strict';
const game=require('./spear-match');
// SPEAR_SESSION_BEGIN
// Both the Node service and the P2P host use the same state transitions.
function createSpearSession(game,mode,publish,now=()=>performance.now()){
    let state=game.create(mode),changed=now(),timer;
    function snapshot(){
        const {maps,...s}=state,t=now();
        return {...s,elapsed:t-changed,arenaTime:t/1000,range:s.phase==='reward'?game.rewardRange(s):null};
    }
    function change(fn){fn();state.seq++;changed=now();publish();}
    function schedule(delay,fn){clearTimeout(timer);timer=setTimeout(fn,delay);if(timer&&typeof timer.unref==='function')timer.unref();}
    function play(i,msg){
        const s=state;
        if(msg.type==='restart'&&i===0&&s.phase==='won'){
            change(()=>{state=game.create(s.mapMode);state.seq=s.seq;state.mods=s.mods;});return true;
        }
        if(s.turn!==i)return false;
        if(msg.type==='reward'&&s.phase==='reward'&&game.reward(s,msg.x,msg.pose)){change(()=>{});return true;}
        if(msg.type!=='throw'||s.phase!=='ready'||!game.validThrow(msg.vx,msg.vy))return false;
        const out=game.calculate(s,msg.vx,msg.vy,now()/1000);
        change(()=>{s.shot=out.shot;s.phase='fly';});
        schedule(out.shot.seconds*1000,()=>{
            let result;
            change(()=>{result=game.impact(s,out);});
            schedule(result.delay,()=>change(()=>game.advance(s,result)));
        });
        return true;
    }
    function setMod(msg){
        if(state.phase!=='ready')return {message:'请等下一次瞄准回合再应用'};
        if(!game.debugSet(state,msg.player,msg.size,msg.shield,msg.guide))return {message:'调试参数无效'};
        change(()=>{});return {unlocked:true,saved:true};
    }
    return {snapshot,play,setMod,close:()=>clearTimeout(timer)};
}
// SPEAR_SESSION_END
module.exports={createSpearSession:(mode,publish)=>createSpearSession(game,mode,publish)};
