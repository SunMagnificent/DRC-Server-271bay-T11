'use strict';
const {pool,verifyPassword}=require('../db');
const {signToken,requirePlayground,checkLoginLimit,recordLoginFailure,recordLoginSuccess}=require('../lib/auth');
const access=require('../lib/playground-admin');
const {allowsPlaygroundOrigin}=require('../lib/config');
module.exports=app=>{
  const binding=process.env.PLAYGROUND_ADMIN_USERNAME?.trim();
  const base='/api/playground/admin-entry';
  app.post(base+'/login',async(req,res)=>{
    res.set('Cache-Control','no-store');
    const fail=(status,message)=>res.status(status).json({success:false,message});
    if(!binding)return fail(403,'此部署未启用游乐场独立入口');
    if(!allowsPlaygroundOrigin(req.get('origin'),req.get('host'))||!req.is('application/json'))return fail(403,'请从独立入口打开');
    const {username,password,playerPassword}=req.body||{};
    if(typeof username!=='string'||typeof password!=='string'||typeof playerPassword!=='string'||!username.trim()||!password||!playerPassword||username.length>50||password.length>256||playerPassword.length>256)return fail(400,'请完整填写登录信息');
    const remote=req.socket.remoteAddress==='127.0.0.1'||req.socket.remoteAddress==='::ffff:127.0.0.1'?req.get('x-real-ip')||req.socket.remoteAddress:req.socket.remoteAddress;
    const keys=['playground-admin:source:'+remote,'playground-admin:binding:'+binding];
    if(keys.some(k=>!checkLoginLimit(k).ok))return fail(429,'尝试次数过多，请稍后再试');
    try{
      const [admins]=await pool.query('SELECT id, password_hash FROM admins WHERE username=? LIMIT 1',[username.trim()]);
      const [players]=await pool.query('SELECT id, username, password_hash FROM users WHERE username=? AND is_active=TRUE LIMIT 1',[binding]);
      const a=admins[0],p=players[0];
      if(!a||!p||!verifyPassword(password,a.password_hash)||!verifyPassword(playerPassword,p.password_hash)){
        keys.forEach(recordLoginFailure);return fail(401,'账号或密码不正确');
      }
      keys.forEach(recordLoginSuccess);
      const token=signToken({type:'playground',uid:p.id,username:p.username},access.ttl);
      res.json({success:true,token,capability:access.issue(p.id),user:{id:p.id,username:p.username}});
    }catch(e){console.error('playground standalone login:',e.message);return fail(503,'登录服务暂不可用');}
  });
  app.get(base+'/access',requirePlayground,(req,res)=>{
    res.set('Cache-Control','no-store').json({success:true,enabled:access.allowed(req.user.uid,req.get('x-playground-admin'))});
  });
};
