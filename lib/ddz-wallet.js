const {pool}=require('../db');
const {HOLD}=require('../public/playground/doudizhu/rules');
const TTL=20*60*1000;
async function schema(){
  await pool.query(`CREATE TABLE IF NOT EXISTS ddz_wallet (uid INT NOT NULL PRIMARY KEY, balance BIGINT UNSIGNED NOT NULL DEFAULT 3000, FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ddz_reservation (round_id CHAR(36) NOT NULL, uid INT NOT NULL, expires BIGINT NOT NULL, PRIMARY KEY(round_id,uid), INDEX(uid,expires), INDEX(expires), FOREIGN KEY(uid) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ddz_ledger (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, uid INT NOT NULL, round_id CHAR(36), delta BIGINT NOT NULL, balance BIGINT UNSIGNED NOT NULL, actor VARCHAR(120), reason VARCHAR(255) NOT NULL, created TIMESTAMP DEFAULT CURRENT_TIMESTAMP, UNIQUE(round_id,uid), INDEX(uid,id)) ENGINE=InnoDB`);
}
async function tx(fn){const c=await pool.getConnection();try{await c.beginTransaction(); const r=await fn(c);await c.commit();return r;}catch(e){await c.rollback();throw e;}finally{c.release();}}
async function wallet(c,uid){await c.query('INSERT IGNORE INTO ddz_wallet(uid) VALUES (?)',[uid]);const [[w]]=await c.query('SELECT balance FROM ddz_wallet WHERE uid=? FOR UPDATE',[uid]);if(!w)throw Error('用户不存在');return Number(w.balance);}
async function reserved(c,uid){const [rows]=await c.query('SELECT expires FROM ddz_reservation WHERE uid=? AND expires>? FOR UPDATE',[uid,Date.now()]);return rows.length*HOLD;}
async function reserve(id,players){return tx(async c=>{
  const expires=Date.now()+TTL;
  for(const p of [...players].sort((a,b)=>a.uid-b.uid)){
    const total=await wallet(c,p.uid);
    if(total-await reserved(c,p.uid)<HOLD)throw Error(`${p.name} 可用 QB 不足 ${HOLD}`);
    await c.query('INSERT INTO ddz_reservation (round_id,uid,expires) VALUES (?,?,?)',[id,p.uid,expires]);
  }
  return expires;
});}
async function settle(id,players,delta){return tx(async c=>{
  const balances=[];
  for(const i of [0,1,2].sort((a,b)=>players[a].uid-players[b].uid)){
    const uid=players[i].uid,total=await wallet(c,uid);
    const [[prev]]=await c.query('SELECT balance FROM ddz_ledger WHERE round_id=? AND uid=?',[id,uid]);
    if(prev){balances[i]=Number(prev.balance);continue;}
    const [[hold]]=await c.query('SELECT expires FROM ddz_reservation WHERE round_id=? AND uid=? FOR UPDATE',[id,uid]);
    if(!hold||hold.expires<=Date.now()||total+delta[i]<0||Math.abs(delta[i])>HOLD)throw Error('结算额度已失效');
    balances[i]=total+delta[i];
    await c.query('UPDATE ddz_wallet SET balance=? WHERE uid=?',[balances[i],uid]);
    await c.query('INSERT INTO ddz_ledger(uid,round_id,delta,balance,reason) VALUES (?,?,?,?,?)',[uid,id,delta[i],balances[i],'斗地主小局结算']);
    await c.query('DELETE FROM ddz_reservation WHERE round_id=? AND uid=?',[id,uid]);
  }return balances;
});}
async function release(id){await pool.query('DELETE FROM ddz_reservation WHERE round_id=?',[id]);}
async function adjust(username,mode,amount,actor,reason){return tx(async c=>{
  const [[u]]=await c.query('SELECT id FROM users WHERE username=?',[username]);if(!u)throw Error('用户不存在');
  const total=await wallet(c,u.id),next=mode==='set'?amount:mode==='add'?total+amount:total-amount;
  if(next<await reserved(c,u.id)||next>1e9)throw Error('余额无效或低于对局预留额度');
  await c.query('UPDATE ddz_wallet SET balance=? WHERE uid=?',[next,u.id]);
  await c.query('INSERT INTO ddz_ledger(uid,delta,balance,actor,reason) VALUES (?,?,?,?,?)',[u.id,next-total,next,actor,reason]);return next;
});}
function cleanup(){pool.query('DELETE FROM ddz_reservation WHERE expires<?',[Date.now()-TTL]).catch(()=>{});}
module.exports={schema,reserve,settle,release,adjust,cleanup};
