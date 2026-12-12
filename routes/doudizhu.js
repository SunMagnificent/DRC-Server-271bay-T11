const {pool}=require('../db');
const {requirePlayground}=require('../lib/auth');
const G=require('../lib/ddz-room');
const root='/api/playground/doudizhu';
module.exports=app=>{
  function add(method,path,fn){app[method](root+path,requirePlayground,async(req,res)=>{
    try{res.set('Cache-Control','no-store').json({success:true,...await fn(req)});}catch(e){
      if(e.code){console.error('doudizhu API:',e.message);return res.status(500).json({success:false,message:'斗地主服务暂不可用'});}
      res.status(400).json({success:false,message:e instanceof TypeError?'请求数据无效':e.message});
    }
  });}
  add('get','/ranking',async(req)=>{
    const [rows]=await pool.query('SELECT u.id, u.username, COALESCE(w.balance,3000) AS qb FROM users u LEFT JOIN ddz_wallet w ON u.id=w.uid WHERE u.is_active=TRUE ORDER BY qb DESC,u.username ASC LIMIT 50');
    const [[me]]=await pool.query('SELECT u.username,COALESCE(w.balance,3000) AS balance FROM users u LEFT JOIN ddz_wallet w ON u.id=w.uid WHERE u.id=? AND u.is_active=TRUE',[req.user.uid]);if(!me)throw Error('账号不可用');
    const [[rank]]=await pool.query('SELECT COUNT(*)+1 AS ranking FROM users u LEFT JOIN ddz_wallet w ON u.id=w.uid WHERE u.is_active=TRUE AND (COALESCE(w.balance,3000)>? OR (COALESCE(w.balance,3000)=? AND u.username<?))',[me.balance,me.balance,me.username]);
    return {balance:Number(me.balance),rank:Number(rank.ranking),rows:rows.map(row=>({name:row.username,qb:Number(row.qb)}))};
  });
  add('post','/rooms',async req=>({roomId:await G.create(req.user.uid,req.body||{})}));
  add('post','/rooms/:room/join',async req=>{const r=G.get(req.params.room);return {roomId:r.id,seat:await G.join(r,req.user.uid)};});
  add('get','/rooms/:room/rounds/:id',async req=>{const r=G.get(req.params.room);return {data:G.status(r,G.member(r,req.user.uid),req.params.id)};});
  add('post','/rooms/:room/rounds/:id',async req=>{const r=G.get(req.params.room);return {data:await G.report(r,G.member(r,req.user.uid),req.params.id,req.body||{})};});
};
