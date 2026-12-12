'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const E=require('./public/playground/billiards/engine');
const Rooms=require('./lib/billiards-room');
const input=(s,power=1)=>({seq:s.seq,angle:0,power});
const without=(s,...ids)=>s.balls.map((b,i)=>ids.includes(i)?null:b);
test('固定步长开球、带帧与无帧结算一致，输入不修改原球局',()=>{
  const s=E.initial(),a=E.strike(s,input(s)),b=E.strike(s,input(s),false);
  assert.deepEqual(a.state,b.state);assert.equal(a.first,1);assert.ok(a.frames.length>10);assert.equal(a.state.seq,1);
  assert.deepEqual(s,E.initial());assert.throws(()=>E.strike(a.state,input(s)),/参数/);
  assert.ok(E.aim(s,s.balls[0],0).target);
});
test('错过目标给自由球，白球摆位不可盖住球或放进袋口',()=>{
  const s=E.initial(),miss=E.strike(s,input(s,.05)).state;
  assert.equal(miss.free,true);assert.equal(miss.turn,1);assert.equal(miss.balls[0],null);
  for(const pos of [[0,0],[10,10],miss.balls[1],[NaN,240]])assert.equal(E.legalPlace(miss,pos),false);
  assert.throws(()=>E.strike(miss,input(miss)),/摆放/);
  assert.doesNotThrow(()=>E.strike(miss,{...input(miss),place:[235,240]}));
});
test('开球不分组，混色开放，单色分组；先碰错球判罚',()=>{
  const s=E.initial();
  const breakHit=E.adjudicate(s,without(s,1),1,true,[1]);assert.deepEqual(breakHit.groups,[0,0]);
  const mix=E.adjudicate(breakHit,without(breakHit,2,9),2,true,[2,9]);assert.deepEqual(mix.groups,[0,0]);
  const assigned=E.adjudicate(mix,without(mix,3),3,false,[3]);assert.deepEqual(assigned.groups,[1,2]);assert.equal(assigned.turn,0);
  const foul=E.adjudicate(assigned,without(assigned),10,true,[]);assert.equal(foul.free,true);assert.equal(foul.turn,1);
  const noRail=E.adjudicate(assigned,without(assigned),4,false,[]);assert.match(noRail.message,/无球入袋/);
});
test('黑 8：开球重摆、提前进判负、清完合法进取胜、白球同落判负',()=>{
  const s=E.initial();
  assert.equal(E.adjudicate(s,without(s,8),1,true,[8]).breaking,true);
  const assigned={...s,groups:[1,2],breaking:false};
  assert.equal(E.adjudicate(assigned,without(assigned,8),1,true,[8]).winner,1);
  const clean={...assigned,balls:without(assigned,1,2,3,4,5,6,7)};
  assert.equal(E.adjudicate(clean,without(clean,8),8,false,[8]).winner,0);
  assert.equal(E.adjudicate(clean,without(clean,0,8),8,false,[0,8]).winner,1);
});
function socket(){return {readyState:1,packets:[],send(s){this.packets.push(JSON.parse(s));},close(){this.readyState=3;}};}
const host={uid:10,username:'host'},guest={uid:20,username:'guest'};
test('双人房校验、准备开局、出杆去重、断线快照和同房重开',()=>{
  const r=Rooms.get(Rooms.create(host,'server')),a=socket(),b=socket();
  const relay=(i,type,extra={})=>Rooms.message(r,i,i?b:a,{type,...extra});
  assert.match(r.id,/^[A-Z0-9]{8}$/);assert.equal(Rooms.canInvite(r,10),true);assert.equal(Rooms.canInvite(r,20),false);
  Rooms.attach(r,0,a);assert.throws(()=>relay(0,'start'),/准备/);
  Rooms.join(r,guest);assert.throws(()=>Rooms.join(r,{uid:30}),/满/);assert.equal(Rooms.canInvite(r,10),false);
  Rooms.attach(r,1,b);assert.throws(()=>relay(0,'start'),/准备/);relay(1,'ready');
  assert.equal(Rooms.view(r).canStart,true);assert.throws(()=>relay(1,'start'),/准备/);relay(0,'start');
  const shot={round:1,input:input(r.state)};
  assert.throws(()=>relay(1,'shot',shot),/不能出杆/);relay(0,'shot',shot);assert.throws(()=>relay(0,'shot',shot),/不能出杆/);
  Rooms.detach(r,1,b);assert.equal(Rooms.view(r).linked,false);Rooms.attach(r,1,b);
  assert.equal(b.packets.at(-1).state.seq,1);
  r.finished=true;r.readyAt=0;relay(1,'return',{round:1});assert.equal(Rooms.view(r).canStart,false);
  relay(1,'ready');relay(0,'start');assert.equal(r.state.turn,1);relay(0,'leave');assert.equal(Rooms.lookup(r.id),null);
});
for(const mode of ['lan','p2p'])test(`${mode} 只转发当前世代信令，双方直连就绪才能开始`,()=>{
  const r=Rooms.get(Rooms.create(host,mode)),a=socket(),b=socket();
  Rooms.join(r,guest);Rooms.attach(r,0,a);Rooms.attach(r,1,b);
  const epoch=r.epoch,relay=(i,type,extra)=>Rooms.message(r,i,i?b:a,{type,...extra});
  relay(0,'signal',{epoch,signal:{candidate:'demo'}});assert.equal(b.packets.at(-1).type,'signal');
  relay(0,'link',{epoch,open:true});assert.throws(()=>relay(1,'ready'),/连接/);
  relay(1,'link',{epoch,open:true});relay(1,'ready');relay(0,'start');assert.equal(r.state,null);
  assert.throws(()=>relay(0,'shot',{round:1,input:input(E.initial())}),/不能出杆/);
  relay(0,'retry');relay(1,'link',{epoch,open:true});assert.equal(Rooms.view(r).linked,false);
  relay(0,'finished',{round:1});relay(1,'return',{round:1});assert.equal(r.stage,'waiting');relay(0,'leave');
});
const layout=(...points)=>({...E.initial(),breaking:false,balls:Array.from({length:16},(_,i)=>points[i]||null)});
test('跳球越过障碍，落地碰到后面的球；跳出台面判自由球',()=>{
  const s=layout([200,240],[308,240],[535,240]);
  const flat=E.strike(s,input(s,.73)),j=E.strike(s,{...input(s,.73),technique:'jump'});
  assert.equal(flat.first,1);assert.equal(j.first,2);assert.ok(j.frames.some(f=>f[0]?.[2]>30));
  assert.ok(j.state.balls.every(b=>!b||b.length===2));
  const edge=layout([865,240],[300,240]),off=E.strike(edge,{...input(edge),technique:'jump'});
  assert.deepEqual(off.off,[0]);assert.equal(off.state.free,true);assert.match(off.state.message,/跳出台面/);
});
test('高杆跟球、低杆回拉、左右塞改变反弹；扎杆左右弧线镜像',()=>{
  const s=layout([200,240],[295,240]);
  const f=E.strike(s,{...input(s,.5),spin:1}),d=E.strike(s,{...input(s,.5),spin:-1});
  assert.ok(f.state.balls[0][0]>400);assert.ok(d.state.balls[0][0]<160);
  const bank=layout([275,110],[700,400]),bankInput={...input(bank,.7),angle:-.9};
  const right=E.strike(bank,{...bankInput,side:1}),left=E.strike(bank,{...bankInput,side:-1});
  assert.ok(Math.hypot(...right.frames[14][0].slice(0,2).map((x,i)=>x-left.frames[14][0][i]))>20);
  const arc=layout([200,240],[700,240]),jumpInput={...input(arc,.73),technique:'masse'};
  const cr=E.strike(arc,{...jumpInput,side:1},true,true),cl=E.strike(arc,{...jumpInput,side:-1},true,true);
  assert.ok(cr.frames[9][0][1]>285);assert.ok(cl.frames[9][0][1]<195);assert.equal(cr.state,arc);
  for(const invalid of [{technique:'unknown'},{spin:.9,side:.9},{side:'1'},{spin:Infinity}])assert.throws(()=>E.strike(s,{...input(s),...invalid}),/杆法/);
});
test('服务器传输杆法及二维击点，并拒绝无效杆法后仍允许出杆',()=>{
  const r=Rooms.get(Rooms.create(host,'server')),a=socket(),b=socket();
  Rooms.join(r,guest);Rooms.attach(r,0,a);Rooms.attach(r,1,b);
  Rooms.message(r,1,b,{type:'ready'});Rooms.message(r,0,a,{type:'start'});
  const move={...input(r.state,.42),technique:'jump',side:-.5,spin:.4};
  assert.throws(()=>Rooms.message(r,0,a,{type:'shot',round:1,input:{...move,technique:'bad'}}),/杆法/);
  assert.equal(r.state.seq,0);
  Rooms.message(r,0,a,{type:'shot',round:1,input:move});const sent=b.packets.at(-1);
  assert.equal(sent.type,'shot');assert.equal(sent.input.technique,'jump');assert.equal(sent.input.side,-.5);assert.equal(sent.input.spin,.4);
  assert.deepEqual(sent.state,E.strike(E.initial(),move,false).state);Rooms.message(r,0,a,{type:'leave'});
});
