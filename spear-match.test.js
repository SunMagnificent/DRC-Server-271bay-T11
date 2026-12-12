'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const game=require('./lib/spear-match');
function headShot(s){for(let x=500;x<=924;x+=4)for(let y=-400;y<=0;y+=2){if(!game.validThrow(x,y))continue;const out=game.calculate(s,x,y);if(out.label==='头部')return out;}throw Error('no head trajectory');}
test('invalid inputs and misses are bounded',()=>{
 for(const [x,y] of [[1e8,0],[0,0],['900',0],[0,Infinity],[NaN,1]])assert.equal(game.validThrow(x,y),false);
 for(const map of [0,1,2]){const s=game.create(map),out=game.calculate(s,0,500),i=game.impact(s,out);assert.equal(out.damage,undefined);game.advance(s,i);assert.equal(s.turn,1);assert.deepEqual(s.hp,[100,100]);}
});
test('head damage, stance reward, round refill and first to three',()=>{
 const s=game.create(0),out=headShot(s);assert.equal(out.damage,45);
 for(let round=1;round<=3;round++)for(let shot=1;shot<=3;shot++){
  assert.equal(s.turn,0);const a=game.impact(s,out);game.advance(s,a);
  if(round===3&&shot===3){assert.equal(s.phase,'won');assert.deepEqual(s.score,[3,0]);break;}
  assert.equal(s.phase,'reward');assert.equal(game.reward(s,960,0),false);assert.equal(game.reward(s,142,2),true);assert.equal(s.stance[0],2);assert.equal(s.turn,1);
  game.advance(s,{scored:false,head:false});assert.equal(s.turn,0);
  if(shot===3){assert.equal(s.round,round+1);assert.deepEqual(s.hp,[100,100]);}
 }
});
test('debug settings are validated and guidance ignores gesture direction',()=>{
 for(let map=0;map<3;map++){
  const s=game.create(map);s.stance[1]=2;
  assert.equal(game.debugSet(s,2,1,true,true),false);assert.equal(game.debugSet(s,0,10,false,false),false);
  assert.equal(game.debugSet(s,0,.65,false,true),true);assert.equal(game.debugSet(s,1,1.45,true,false),true);
  const a=game.calculate(s,-800,50),b=game.calculate(s,800,-50);
  assert.deepEqual(a,b);assert.equal(a.label,'头部');assert.equal(a.shot.arch,560);assert.equal(a.shot.x,848-23*1.45);
  const outcome=game.impact(s,a);assert.equal(s.hp[1],77);assert.equal(outcome.head,true);game.advance(s,outcome);assert.equal(s.phase,'reward');
 }
});
const {readFileSync}=require('node:fs');
const {MAP_NAMES,ROTATION,groundAt,movementBounds}=require('./lib/spear-maps');

test('local and online canvases embed the same map definitions as the server',()=>{
 const block=text=>text.match(/\/\/ SPEAR_MAPS_BEGIN[\s\S]*?\/\/ SPEAR_MAPS_END/)[0];
 const read=p=>readFileSync(require.resolve(p),'utf8');
 const expected=block(read('./lib/spear-maps.js'));
 for(const page of ['index','online'])assert.equal(block(read(`./public/playground/spear-duel/${page}.html`)),expected);
});

test('towers block flat shots, bridge has two routes, and tides change collision',()=>{
 for(const [map,vx,vy] of [[3,430,-526],[4,432,-520],[4,888,-244],[5,888,-244]]){
  assert(game.validThrow(vx,vy));
  const s=game.create(map);
  assert.equal(game.calculate(s,vx,vy).label,'头部');
  s.turn=1;assert.equal(game.calculate(s,-vx,vy).label,'头部');
 }
 for(const [map,vx,vy,l,r] of [[3,820,-90,233,243],[4,400,-496,322,435],[5,890,-185,420,500]]){
  const s=game.create(map),out=game.calculate(s,vx,vy);
  assert.match(out.message,/撞到地形/);assert(out.shot.x>=l&&out.shot.x<=r);
 }
 const tide=game.create(5);tide.round=2;
 assert.equal(game.calculate(tide,890,-185).label,'脚部');
 assert.notDeepEqual(groundAt(5,1),groundAt(5,2));
 for(let map=3;map<MAP_NAMES.length;map++)for(let i=0;i<2;i++){
  const s=game.create(map);s.turn=i;
  const [lo,hi]=movementBounds(map,i),[a,b]=game.rewardRange(s);
  assert(a>=lo&&b<=hi&&a<=s.xx[i]&&b>=s.xx[i]);
 }
});

test('fixed maps stay fixed; rotation is unique and preserves score, including match point',()=>{
 for(let map=0;map<MAP_NAMES.length;map++){
  const fixed=game.create(map);
  game.advance(fixed,{scored:true,head:false});assert.equal(fixed.map,map);
 }
 const s=game.create(ROTATION),seen=[];
 assert.deepEqual([...s.maps].sort((a,b)=>a-b),MAP_NAMES.map((_,i)=>i));
 for(let round=1;round<=5;round++){
  seen.push(s.map);assert.equal(s.round,round);
  s.hp=[20,20];s.xx=[130,830];s.stance=[1,2];
  s.score[s.turn]++;
  const score=s.score.slice();game.advance(s,{scored:true,head:false});
  assert.deepEqual(s.score,score);
  if(round<5){assert.deepEqual(s.hp,[100,100]);assert.deepEqual(s.xx,[112,848]);assert.deepEqual(s.stance,[0,0]);}
 }
 assert.deepEqual(seen,s.maps.slice(0,5));assert.equal(new Set(seen).size,5);
 assert.equal(s.phase,'won');assert.equal(s.map,seen.at(-1));
 assert.equal(game.create(s.mapMode).maps.length,MAP_NAMES.length);
});

test('wind flips with the round and generates a curved animation path',()=>{
 const s=game.create(6),a=game.calculate(s,888,-244);s.round=2;
 const b=game.calculate(s,888,-244);
 assert.equal(a.label,'头部');assert(a.shot.path.length>10&&b.shot.path.length>10);
 assert(a.shot.path[20][1]>b.shot.path[20][1]);
 assert.deepEqual(a.shot.path.at(-1),[a.shot.seconds,a.shot.x,a.shot.y]);
});
test('pendulum blocks by timing while a high throw clears it',()=>{
 const s=game.create(7);
 assert.equal(game.calculate(s,888,-244,0).label,'头部');
 assert.match(game.calculate(s,888,-244,.8).message,/钟摆/);
 for(const t of [0,.4,.8,1.2])assert.equal(game.calculate(s,530,-430,t).label,'头部');
});
test('the browser host embeds the same engine and session flow as Node',()=>{
 const online=readFileSync(require.resolve('./public/playground/spear-duel/online.html'),'utf8');
 for(const [name,file] of [['ENGINE','./lib/spear-match'],['SESSION','./lib/spear-session']]){
  const block=text=>text.match(new RegExp('// SPEAR_'+name+'_BEGIN[\\s\\S]*?// SPEAR_'+name+'_END'))[0];
  assert.equal(block(online),block(readFileSync(require.resolve(file),'utf8')));
 }
 const {createSpearSession}=require('./lib/spear-session');let changes=0;
 const s=createSpearSession(7,()=>changes++);
 assert.equal(s.play(1,{type:'throw',vx:500,vy:-250}),false);
 assert.equal(s.play(0,{type:'throw',vx:500,vy:-250}),true);
 assert.equal(s.snapshot().phase,'fly');assert.equal(changes,1);
 assert.equal(s.play(0,{type:'throw',vx:500,vy:-250}),false);s.close();
});

test('breakwall: mirrored high lob clears, two lower shots destroy one wall without hurting players',()=>{
 for(const attacker of [0,1]){
  const s=game.create(1),opponent=1-attacker,sign=attacker?-1:1;
  assert.deepEqual(s.walls,[2,2]);s.turn=attacker;
  assert.equal(game.calculate(s,sign*450,-504).label,'头部');
  assert.equal(game.calculate(s,sign*538,-400).wall,attacker);
  for(const remaining of [1,0]){
   const out=game.calculate(s,sign*502,-408);
   assert.equal(out.wall,opponent);assert.equal(s.walls[opponent],remaining+1);
   const result=game.impact(s,out);
   assert.deepEqual(s.hp,[100,100]);assert.deepEqual(s.score,[0,0]);assert.equal(s.hit,null);
   assert.equal(s.walls[attacker],2);assert.equal(s.walls[opponent],remaining);
   assert.match(s.message,remaining?/掩体剩 1 次/:/掩体已碎/);
   game.advance(s,result);assert.equal(s.phase,'ready');assert.equal(s.turn,opponent);
   game.advance(s,{scored:false,head:false});assert.equal(s.turn,attacker);
  }
  assert.equal(game.calculate(s,sign*502,-408).label,'身体');
 }
});
test('breakwall: durability resets on the next small round and follows map rotation',()=>{
 const fixed=game.create(1);fixed.walls=[0,1];
 game.advance(fixed,{scored:true,head:false});assert.equal(fixed.round,2);assert.deepEqual(fixed.walls,[2,2]);
 const s=game.create(ROTATION);s.maps=[0,1,2];s.map=0;s.walls=[];
 game.advance(s,{scored:true,head:false});assert.equal(s.map,1);assert.deepEqual(s.walls,[2,2]);
 s.walls=[0,0];game.advance(s,{scored:true,head:false});assert.equal(s.map,2);assert.deepEqual(s.walls,[]);
});

test('towergate: either side can bypass or arm the gate, but only the shooter gets one open throw',()=>{
 for(const i of [0,1]){
  const s=game.create(3),d=i?-1:1;s.turn=i;
  assert.deepEqual(s.gates,[false,false]);
  assert.equal(game.calculate(s,d*430,-526).label,'头部');
  assert.equal(game.calculate(s,d*888,-244).gate,'gate');
  const open=game.calculate(s,d*532,-428);assert.equal(open.gate,'switch');assert.deepEqual(s.gates,[false,false]);
  const result=game.impact(s,open);assert.deepEqual(s.hp,[100,100]);assert.deepEqual(s.score,[0,0]);assert.match(s.message,/自己下次投掷开闸/);
  assert.equal(s.gates[i],true);
  game.advance(s,result);assert.equal(s.turn,1-i);
  const block=game.calculate(s,-d*888,-244);assert.equal(block.gate,'gate');
  game.advance(s,game.impact(s,block));assert.equal(s.turn,i);assert.equal(s.gates[i],true);
  const through=game.calculate(s,d*888,-244);assert.equal(through.label,'头部');
  game.advance(s,game.impact(s,through));assert.equal(s.phase,'reward');assert.deepEqual(s.gates,[false,false]);
  assert.equal(game.reward(s,s.xx[i],0),true);assert.equal(game.calculate(s,-d*888,-244).gate,'gate');
 }
});
test('towergate: players can reserve independently, misses consume the open throw, and rounds reset it',()=>{
 const s=game.create(3);
 const throwAndAdvance=(vx,vy)=>game.advance(s,game.impact(s,game.calculate(s,vx,vy)));
 throwAndAdvance(532,-428);throwAndAdvance(-532,-428);assert.deepEqual(s.gates,[true,true]);
 throwAndAdvance(0,500);assert.deepEqual(s.gates,[false,true]);
 throwAndAdvance(-532,-428);assert.deepEqual(s.gates,[false,false]);
 s.gates=[true,true];game.advance(s,{scored:true,head:false});assert.equal(s.round,2);assert.deepEqual(s.gates,[false,false]);
 const rotation=game.create(ROTATION);rotation.maps=[0,3,1];rotation.map=0;rotation.gates=[];
 game.advance(rotation,{scored:true,head:false});assert.equal(rotation.map,3);assert.deepEqual(rotation.gates,[false,false]);
 game.advance(rotation,{scored:true,head:false});assert.equal(rotation.map,1);assert.deepEqual(rotation.gates,[]);
});
