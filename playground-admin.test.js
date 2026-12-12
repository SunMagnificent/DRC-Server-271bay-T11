require('./tools/test-env');
'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const express=require('express'),db=require('./db'),access=require('./lib/playground-admin'),R=require('./lib/billiards-room'),E=require('./public/playground/billiards/engine');
const {verifyToken}=require('./lib/auth');
test('standalone login checks both credentials and binds only test-player',async()=>{
  const old=db.pool.query;let server;
  process.env.PLAYGROUND_ADMIN_USERNAME='test-player';
  process.env.PLAYGROUND_ORIGIN='https://playground.example.org';
  try{
    db.pool.query=async(sql)=>sql.includes('admins')?[[{id:9,password_hash:db.hashPassword('test-admin-password')}]]:[[ {id:330,username:'test-player',password_hash:db.hashPassword('test-player-password')} ]];
    const origin='https://playground.example.org',app=express();app.use(express.json());require('./routes/playground-admin')(app);
    await new Promise(r=>{server=app.listen(0,'127.0.0.1',r);});
    const base='http://127.0.0.1:'+server.address().port+'/api/playground/admin-entry';
    const post=(playerPassword,o=origin)=>fetch(base+'/login',{method:'POST',headers:{origin:o,'content-type':'application/json'},body:JSON.stringify({username:'test-admin',password:'test-admin-password',playerPassword})});
    assert.equal((await post('test-player-password','https://example.com')).status,403);
    assert.equal((await post('wrong')).status,401);
    const res=await post('test-player-password');assert.equal(res.status,200);const d=await res.json(),identity=verifyToken(d.token);assert.equal(identity.type,'playground');assert.equal(identity.uid,330);assert.equal(identity.aid,undefined);
    const get=key=>fetch(base+'/access',{headers:{authorization:'Bearer '+d.token,'x-playground-admin':key}}).then(r=>r.json());
    assert.equal((await get('bad')).enabled,false);assert.equal((await get(d.capability)).enabled,true);assert.equal(access.allowed(331,d.capability),false);
    access.issue(330);assert.equal((await get(d.capability)).enabled,false);
  }finally{db.pool.query=old;if(server)await new Promise(r=>server.close(r));await db.pool.end();}
});
function mock(){return {readyState:1,packets:[],send(s){this.packets.push(JSON.parse(s));},close(){this.readyState=3;}};}
test('only authenticated socket can make guaranteed pot; plain shot never gains assist via packet',()=>{
  const start=()=>{const h={uid:330,username:'test-player'},g={uid:331,username:'guest'},r=R.get(R.create(h,'server')),a=mock(),b=mock();R.join(r,g);R.attach(r,0,a);R.attach(r,1,b);R.message(r,1,b,{type:'ready'});R.message(r,0,a,{type:'start'});return {r,a,b};};
  const shot={type:'shot',round:1,assisted:true,input:{seq:0,angle:Math.PI,power:.1}};
  let {r,a,b}=start();assert.throws(()=>R.message(r,0,a,shot),/管理员登录已失效/);assert.equal(r.state.seq,0);R.message(r,0,a,{...shot,assisted:false});assert.equal(r.state.free,true);assert.equal(b.packets.at(-1).frames,undefined);R.message(r,0,a,{type:'leave'});
  ({r,a,b}=start());a.playgroundAdminAccess=access.issue(330);R.message(r,0,a,shot);
  assert.equal(r.state.free,false);assert.equal(r.state.turn,0);assert.equal(r.state.balls.filter(Boolean).length,15);
  assert.ok(b.packets.at(-1).frames.length>5);assert.equal('assisted' in b.packets.at(-1),false);R.message(r,0,a,{type:'leave'});
  const s=E.initial();s.free=true;s.balls[0]=null;assert.throws(()=>E.assisted(s,{seq:0,place:null}),/摆放/);
});

test('tracking clears opening, follows original angle to the rail and pots the correct group',()=>{
  let s=E.initial();
  for(let i=0;i<9&&s.winner===null;i++){
    const a=E.assisted(s,{seq:s.seq,angle:Math.PI,power:.5},true);
    assert.equal(a.state.seq,s.seq+1);assert.equal(a.state.breaking,false);
    assert.equal(a.state.turn,0);assert.equal(a.state.free,false);assert.ok(a.frames.some(f=>f[0][0]<25));
    if(i>1&&a.state.winner===null)assert.ok(E.remaining(a.state,s.groups[0])<E.remaining(s,s.groups[0]));
    s=a.state;
  }
  assert.equal(s.winner,0);
});
test('ball counts are capped and edits synchronize without replaying an older shot',()=>{
  const user={uid:400,username:'admin'},r=R.get(R.create(user,'server')),a=mock(),b=mock();R.join(r,{uid:401,username:'guest'});R.attach(r,0,a);R.attach(r,1,b);R.message(r,1,b,{type:'ready'});R.message(r,0,a,{type:'start'});
  const edit={type:'admin-count',round:1,seq:0,group:1,delta:-1};assert.throws(()=>R.message(r,0,a,edit),/管理员/);
  a.playgroundAdminAccess=access.issue(400);R.message(r,0,a,edit);assert.equal(E.remaining(r.state,1),6);assert.deepEqual(a.packets.at(-1),b.packets.at(-1));
  assert.throws(()=>R.message(r,0,a,edit),/调整/);R.message(r,0,a,{...edit,seq:1,delta:1});assert.equal(E.remaining(r.state,1),7);
  assert.throws(()=>R.message(r,0,a,{...edit,seq:2,delta:1}),/上限/);R.message(r,0,a,{type:'leave'});
});
