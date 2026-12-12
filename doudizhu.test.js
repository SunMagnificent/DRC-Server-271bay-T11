const test=require('node:test');
const a=require('node:assert/strict');
const R=require('./public/playground/doudizhu/rules');
const pack=(...groups)=>groups.flatMap(([r,n=1])=>r>=16?[r+36]:Array.from({length:n},(_,i)=>(r-3)*4+i));
test('识别经典牌型，火箭、炸弹及同长度压牌',()=>{
  for(const [type,groups] of Object.entries({single:[[3]],pair:[[7,2]],triple:[[8,3]],triple1:[[8,3],[9]],triple2:[[8,3],[9,2]],rocket:[[16],[17]],bomb:[[15,4]],straight:[[3],[4],[5],[6],[7]],pairs:[[3,2],[4,2],[5,2]],plane:[[8,3],[9,3]],plane1:[[8,3],[9,3],[3],[4]],plane2:[[8,3],[9,3],[3,2],[4,2]],four2:[[8,4],[3],[4]],fourPairs:[[8,4],[3,2],[4,2]]}))a.equal(R.combo(pack(...groups))?.type,type);
  a.equal(R.combo(pack([11],[12],[13],[14],[15])),null);
  a.equal(R.combo([0,0]),null);
  a.equal(R.beats(R.combo(pack([14,4])),R.combo(pack([16],[17]))),false);
  a.equal(R.beats(R.combo(pack([16],[17])),R.combo(pack([15,4]))),true);
});
test('叫抢顺序、没人叫重发、牌数隐私以及只下发自己的手牌',()=>{
  const deck=Array.from({length:54},(_,i)=>i),s=R.create(deck,0,'grab');
  assertThrows(()=>R.act(s,1,{type:'bid',value:1}));
  for(let i=0;i<3;i++)R.act(s,i,{type:'bid',value:0});a.equal(s.phase,'redeal');
  const d=R.create(deck,1,'grab');R.act(d,1,{type:'bid',value:1});R.act(d,2,{type:'bid',value:1});R.act(d,0,{type:'bid',value:1});
  a.equal(d.landlord,0);a.equal(d.mult,4);
  const v=R.view(d,1,false);a.equal(v.hand.length,17);a.equal(v.hands,undefined);a.deepEqual(v.counts,[null,null,null]);a.equal(v.bottom.length,3);
});
const assertThrows=fn=>a.throws(fn);
test('完整牌局复盘、压牌、QB 零和与记录篡改拒绝',()=>{
  const deck=Array.from({length:54},(_,i)=>i),s=R.create(deck,0,'bid');
  R.act(s,0,{type:'bid',value:3});assertThrows(()=>R.act(s,0,{type:'pass'}));assertThrows(()=>R.act(s,0,{type:'play',cards:[17]}));
  while(s.phase!=='done'){const i=s.turn;R.act(s,i,s.last?{type:'pass'}:{type:'play',cards:[s.hands[i][0]]});}
  const result=R.verify([{deck,log:s.log}],0,'bid');a.deepEqual(result.delta,[300,-150,-150]);a.deepEqual(result,R.result(s));
  const corrupt=structuredClone(s.log);corrupt[1].seat=2;assertThrows(()=>R.verify([{deck,log:corrupt}],0,'bid'));
  a.equal(R.HOLD,800);
});
