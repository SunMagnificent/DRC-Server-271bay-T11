'use strict';
const {randomBytes}=require('node:crypto');
const sessions=new Map(), ttl=60*60*1000;
function issue(uid){
  for(const [key,s] of sessions)if(s.uid===String(uid)||s.expires<=Date.now())sessions.delete(key);
  const key=randomBytes(32).toString('hex');sessions.set(key,{uid:String(uid),expires:Date.now()+ttl});return key;
}
function allowed(uid,key){
  if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))return false;
  const s=sessions.get(key);return !!s&&s.uid===String(uid)&&s.expires>Date.now();
}
module.exports={issue,allowed,ttl};
