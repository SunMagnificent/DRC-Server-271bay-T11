/* Run from a merged, isolated project copy. No production DB, accounts, or ports. */
'use strict';
const assert=require('node:assert/strict'), http=require('node:http'), path=require('node:path');
const {randomBytes}=require('node:crypto');
process.env.DRC_TOKEN_SECRET=randomBytes(32).toString('hex');
const puppeteer=require(process.env.PUPPETEER_MODULE||'puppeteer');
const express=require('express'), pool=require('../db').pool;
const {signToken}=require('../lib/auth'),Rooms=require('../lib/billiards-room'),wss=require('../ws/billiards');
const players=[{id:501,username:'台球房主',is_active:true},{id:502,username:'台球好友',is_active:true}];
let invite;
pool.query=async (sql,args=[])=>{
  if(sql.includes('CASE WHEN from_username'))return [[{username:players.find(p=>p.username!==args[0]).username}]];
  if(sql.includes('SELECT id FROM friend_requests'))return [[{id:1}]];
  if(sql.includes('FROM users WHERE username'))return [players.filter(p=>p.username===args[0])];
  if(sql.includes('FROM users WHERE id'))return [players.filter(p=>p.id===args[0])];
  if(sql.includes('SELECT id FROM playground_invites'))return [[]];
  if(sql.includes('INSERT INTO playground_invites')){
    invite={id:1,inviter_username:players[0].username,invitee_username:players[1].username,game_type:args[2],room_id:args[4],status:'pending'};
    return [{insertId:1}];
  }
  if(sql.includes('UPDATE playground_invites')){assert.equal(args[2],players[1].id);invite.status=args[0];return [{affectedRows:1}];}
  if(sql.includes('FROM playground_invites i'))return [[invite]];
  return [[]];
};
const app=express();app.use(express.json());
const server=http.createServer(app);
server.on('upgrade',(req,sock,head)=>{
  if(req.url!=='/ws/playground/billiards')return sock.destroy();
  wss.handleUpgrade(req,sock,head,ws=>wss.emit('connection',ws,req));
});
const enabled=id=>`#${id}:not([hidden]):not([disabled])`;
const val=(p,id)=>p.$eval('#'+id,e=>e.textContent);
const wait=(p,id,s)=>p.waitForFunction((i,text)=>document.getElementById(i).textContent.includes(text),{timeout:15000},id,s);
async function main(){
  let browser;
  try {
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const site=`http://127.0.0.1:${server.address().port}`;process.env.PLAYGROUND_ORIGIN=site;
    require('../routes/playground')(app);require('../routes/billiards')(app);
    app.use(express.static(path.resolve(__dirname,'../public/playground')));
    const unauthorized=await fetch(site+'/api/playground/billiards/rooms',{method:'POST'});assert.equal(unauthorized.status,401);
    browser=await puppeteer.launch({executablePath:process.env.CHROME_BIN,headless:true,args:['--no-sandbox','--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--disable-dev-shm-usage']});
    const errors=[];
    async function page(i,mobile=false){
      const context=await browser.createBrowserContext(),p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));
      if(mobile)await p.setViewport({width:393,height:852,isMobile:true,hasTouch:true,deviceScaleFactor:2});
      await p.evaluateOnNewDocument((origin,t)=>{window.PLAYGROUND_API_BASE=origin+'/api/playground';if(t)localStorage.setItem('playground_token',t);},site,
        i===null?'':signToken({type:'playground',uid:players[i].id,username:players[i].username}));return p;
    }
    const mobile=await page(null,true);
    if(process.env.BILLIARDS_LEGACY==='1'){
      for(const p of [mobile])await p.evaluateOnNewDocument(()=>{
        delete window.globalThis;delete Element.prototype.replaceChildren;
        delete window.ResizeObserver;
        if(window.HTMLDialogElement){delete HTMLDialogElement.prototype.showModal;delete HTMLDialogElement.prototype.close;}
        if(window.SubmitEvent)delete SubmitEvent.prototype.submitter;
      });
    }
    await mobile.goto(site+'/billiards/');await mobile.tap('a[href="?local=1"]');await mobile.waitForSelector(enabled('hit'));
    assert.equal(await mobile.$eval('#waiting',e=>e.hidden),true);
    const size=await mobile.$eval('#table',e=>({wide:e.offsetWidth,tall:e.offsetHeight}));assert.ok(size.wide>=340&&size.tall>=630);
    assert.match(await val(mobile,'turn'),/玩家 1/);
    // Start on the visible rod, then arc up on its right. The rod must follow upward.
    await mobile.evaluate(()=>{
      const proto=CanvasRenderingContext2D.prototype,original=proto.lineTo;
      proto.lineTo=function(x,y){
        if(this.canvas.id==='table'&&this.getLineDash().length)window.guideAngle=Math.atan2(y-240,x-234);
        return original.call(this,x,y);
      };
      document.querySelector('#power').dispatchEvent(new Event('input'));
    });
    await mobile.waitForFunction(()=>Math.abs(window.guideAngle)<.01);
    await mobile.$eval('#table',canvas=>{
      canvas.setPointerCapture=()=>{};
      const r=canvas.getBoundingClientRect(),scale=Math.min(r.width/532,r.height/1012);
      const x=r.left+r.width/2,y=r.top+r.height/2+(234-480)*scale;
      for(const [type,dx,dy] of [['pointerdown',27,-42],['pointermove',27,-65],['pointerup',27,-65]])
        canvas.dispatchEvent(new PointerEvent(type,{pointerId:9,pointerType:'touch',clientX:x+dx,clientY:y+dy}));
    });
    await mobile.waitForFunction(()=>window.guideAngle<-.08);
    await mobile.evaluate(()=>{window.beforeFine=window.guideAngle;});
    const fineBox=await mobile.$eval('#fineAim',e=>{const r=e.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height*.23];});
    await mobile.touchscreen.tap(...fineBox);
    await mobile.waitForFunction(()=>document.querySelector('#fineAim').value==='0'&&window.guideAngle>window.beforeFine+.02);
    // Restore the default aiming angle for the straight break tested below.
    await mobile.reload({waitUntil:'domcontentloaded'});await mobile.waitForSelector(enabled('hit'));

    await mobile.tap('#hit');await wait(mobile,'hint','球在滚动');await wait(mobile,'turn','玩家 2');
    await mobile.tap('#cueSettings');await mobile.waitForSelector('#cueDialog[open]');
    await mobile.tap('[data-cue="masse"]');await mobile.tap('[data-tip="-1,0"]');await mobile.tap('#cueDone');
    assert.equal(await val(mobile,'cueSettings'),'扎杆');await mobile.tap('#hit');await wait(mobile,'hint','球在滚动');
    await mobile.close();console.log('PASS 手机竖屏：本地直接开桌并完成开球');
    const a=await page(0),b=await page(1,true);
    if(process.env.BILLIARDS_LEGACY==='1')for(const p of [a,b])await p.evaluateOnNewDocument(()=>{
      delete window.globalThis;delete Element.prototype.replaceChildren;delete window.ResizeObserver;
      if(window.HTMLDialogElement){delete HTMLDialogElement.prototype.showModal;delete HTMLDialogElement.prototype.close;}
      if(window.SubmitEvent)delete SubmitEvent.prototype.submitter;
    });
    const failed=await page(null);await failed.setRequestInterception(true);
    failed.on('request',r=>r.url().includes('/billiards/game.js')?r.abort():r.continue());
    await failed.goto(site+'/billiards/');await failed.waitForSelector('#startupStatus:not([hidden])');
    assert.equal(await failed.$eval('#menu',el=>el.hidden),false);await failed.close();
    for(const mode of ['server','lan','p2p']){
      await a.goto(site+'/billiards/');await a.click('#online');await a.select('#mode',mode);await a.click('#create button');
      await a.waitForSelector('#waiting:not([hidden])');await wait(a,'connection','等好友加入');
      const code=await val(a,'roomCode');assert.match(code,/^T[A-Z0-9]{7}$/);
      assert.equal(await a.$eval('#start',e=>e.disabled),true);
      if(mode==='server'){
        await a.click('#invite');await a.waitForSelector('#friends option');await a.click('#sendInvite');await wait(a,'inviteStatus','发送邀请');
        const r=await fetch(site+'/api/playground/invites/1/respond',{method:'POST',headers:{Authorization:'Bearer '+signToken({type:'user',uid:players[1].id,username:players[1].username}),'Content-Type':'application/json'},body:'{"accept":true}'});
        const accepted=(await r.json()).invite;assert.equal(accepted.gameName,'台球');assert.equal(accepted.status,'accepted');
        await a.click('#closeFriends');await b.goto(site+'/?room='+accepted.roomId);await b.waitForSelector('#waiting:not([hidden])');
        assert.equal(new URL(b.url()).pathname,'/billiards/');
      }else{
        await b.goto(site+'/billiards/');await b.tap('#online');await b.type('#code',code.toLowerCase());await b.tap('#join button');
      }
      try{await b.waitForSelector(enabled('ready'),{timeout:18000});}catch(e){console.log(mode,await val(a,'connection'),await val(b,'connection'),errors);throw e;}
      assert.equal(await a.$eval('#game',e=>e.hidden),true);assert.equal(await a.$eval('#start',e=>e.disabled),true);
      await b.tap('#ready');await a.waitForSelector(enabled('start'));
      await b.tap('#ready');await a.waitForSelector('#start[disabled]');
      await b.tap('#ready');await a.waitForSelector(enabled('start'));await a.click('#start');
      await a.waitForSelector(enabled('hit'));await b.waitForSelector('#game:not([hidden])');
      assert.equal(await b.$eval('#hit',e=>e.disabled),true);
      await a.click('#hit');await Promise.all([wait(a,'hint','球在滚动'),wait(b,'hint','球在滚动')]);
      await b.waitForSelector(enabled('hit'));assert.equal(await a.$eval('#hit',e=>e.disabled),true);
      if(mode==='server'){
        await b.reload({waitUntil:'domcontentloaded'});await b.waitForSelector(enabled('hit'));
      }else{
        await a.reload({waitUntil:'domcontentloaded'});await b.waitForSelector(enabled('hit'),{timeout:18000});
      }
      await b.tap('#cueSettings');await b.waitForSelector('#cueDialog[open]');await b.tap('[data-cue=jump]');
      await b.tap('[data-tip="0,1"]');await b.tap('#cueDone');assert.equal(await val(b,'cueSettings'),'跳球');
      await b.tap('#hit');await Promise.all([wait(a,'hint','球在滚动'),wait(b,'hint','球在滚动')]);
      await a.evaluate(()=>{window.confirm=()=>true;document.querySelector('#exit').click();});
      await b.waitForSelector('#menu:not([hidden])');assert.equal(Rooms.lookup(code),null);
      console.log(`PASS ${mode}：开房、${mode==='server'?'邀请接受':'手输房间码'}、准备/取消、双方开桌、击球与跳球同步、刷新恢复`);
    }
    assert.deepEqual(errors,[]);await browser.close();browser=null;
  } finally {if(browser)await browser.close();for(const ws of wss.clients)ws.terminate();await new Promise(resolve=>server.close(resolve));await pool.end();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
