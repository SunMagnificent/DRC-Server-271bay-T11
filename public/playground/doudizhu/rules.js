(function (factory) { if (typeof module === 'object') module.exports = factory(); else window.DDZRules = factory(); })(function () {
  'use strict';
  const rank = c => c < 52 ? 3 + (c >> 2) : c - 36;
  const BASE = 50, CAP = 8, HOLD = BASE * CAP * 2;
  function combo(cards) {
    if (!cards.length || cards.length > 20 || new Set(cards).size !== cards.length || cards.some(c => !Number.isInteger(c) || c < 0 || c > 53)) return null;
    const counts = new Map(); for (const c of cards) counts.set(rank(c), (counts.get(rank(c)) || 0) + 1);
    const groups = [[], [], [], [], []]; for (const [r, n] of counts) groups[n].push(r);
    for (const g of groups) g.sort((a,b)=>a-b);
    const n = cards.length, [ , singles, pairs, triples, fours ] = groups;
    const seq = a => a[a.length-1] < 15 && a.every((r,i) => r === a[0] + i);
    const out = (type, high) => ({type, high, n});
    if (n === 2 && singles.includes(16) && singles.includes(17)) return out('rocket',17);
    for (const [i,type] of [[1,'single'],[2,'pair'],[3,'triple'],[4,'bomb']]) if(n===i && groups[i].length===1) return out(type,groups[i][0]);
    if (triples.length === 1 && (n === 4 || n === 5 && pairs.length === 1)) return out(n===4?'triple1':'triple2',triples[0]);
    if (n >= 5 && singles.length === n && seq(singles)) return out('straight',singles[singles.length-1]);
    if (pairs.length >= 3 && n === pairs.length * 2 && seq(pairs)) return out('pairs',pairs[pairs.length-1]);
    if (fours.length === 1 && (n === 6 || n===8 && pairs.length===2)) return out(n===6?'four2':'fourPairs',fours[0]);
    for (const [width,type] of [[3,'plane'],[4,'plane1'],[5,'plane2']]) {
      const len = n / width;
      if (!Number.isInteger(len) || len < 2) continue;
      for (let i = triples.length - len; i >= 0; --i) {
        const core = triples.slice(i,i+len);
        if (seq(core) && (width!==5 || pairs.length===len)) return out(type,core[core.length-1]);
      }
    }
    return null;
  }
  function beats(a,b) { return !!a && (!b || (a.type===b.type ? a.n===b.n && a.high>b.high : a.type==='rocket' || a.type==='bomb' && b.type!=='rocket')); }
  function create(deck, first, rule) {
    if (!Array.isArray(deck) || deck.length!==54 || new Set(deck).size!==54 || deck.some(c=>!Number.isInteger(c)||c<0||c>53)) throw Error('牌组无效');
    if (![0,1,2].includes(first)||!['bid','grab'].includes(rule)) throw Error('开局配置无效');
    return {hands:[deck.slice(0,17),deck.slice(17,34),deck.slice(34,51)], bottom:deck.slice(51), first, turn:first, rule, phase:'bid', entries:0, grabLeft:0, bid:0, owner:-1, landlord:-1, mult:1, last:null, passes:0, log:[], winner:-1};
  }
  function lord(s) { s.landlord=s.owner; s.turn=s.owner; s.hands[s.owner].push(...s.bottom); s.phase='play'; }
  function act(s, seat, move) {
    if (seat!==s.turn || !move || !['bid','grab','play'].includes(s.phase)) throw Error('还没轮到你');
    const next = (seat+1)%3;
    if (s.phase==='bid' || s.phase==='grab') {
      const value=move.value;
      if (move.type!=='bid' || !Number.isInteger(value) || value<0 || (s.rule==='bid' ? value>3 || value!==0&&value<=s.bid : value>1)) throw Error('叫分或叫抢无效');
      s.log.push({seat,type:'bid',value}); s.turn=next;
      if (s.phase==='grab') {
        if(value){s.owner=seat;s.mult=Math.min(CAP,s.mult*2);}
        if(--s.grabLeft===0) lord(s);
      } else {
        s.entries++;
        if(value) {s.bid=value;s.owner=seat;if(s.rule==='bid')s.mult=value;}
        if(s.rule==='grab' && value){s.phase='grab';s.grabLeft=2;}
        else if(value===3 || s.entries===3){if(s.owner===-1)s.phase='redeal';else lord(s);}
      }
      return;
    }
    if (move.type==='pass') {
      if (!s.last || s.last.seat===seat) throw Error('领出时不能过牌');
      s.log.push({seat,type:'pass'});
      if (++s.passes===2) { s.last=null;s.passes=0; }
    } else {
      if (move.type!=='play' || !Array.isArray(move.cards) || move.cards.length>20) throw Error('出牌无效');
      const cards=move.cards.slice().sort((a,b)=>a-b), c=combo(cards);
      if (!beats(c,s.last && s.last.combo) || cards.some(card=>!s.hands[seat].includes(card))) throw Error('牌型无效或压不过上家');
      s.hands[seat]=s.hands[seat].filter(card=>!cards.includes(card));
      s.log.push({seat,type:'play',cards}); s.last={seat,cards,combo:c};s.passes=0;
      if(c.type==='rocket'||c.type==='bomb')s.mult=Math.min(CAP,s.mult*2);
      if(!s.hands[seat].length){s.winner=seat;s.phase='done';return;}
    }
    s.turn=next;
  }
  function result(s) {
    if (s.phase!=='done') throw Error('牌局尚未结束');
    const amount=BASE*s.mult, win=s.winner===s.landlord;
    return {landlord:s.landlord,winner:s.winner,mult:s.mult,delta:[0,1,2].map(i=>i===s.landlord ? (win?2:-2)*amount : (win?-1:1)*amount)};
  }
  function verify(deals, first, rule) {
    if (!Array.isArray(deals)||!deals.length||deals.length>20) throw Error('牌局记录异常');
    let s;
    for (let i=0;i<deals.length;i++) {
      const d=deals[i];s=create(d.deck,(first+i)%3,rule);
      if(!Array.isArray(d.log)||d.log.length>180) throw Error('出牌记录异常');
      for(const m of d.log) act(s,m.seat,m);
      if(s.phase!==(i===deals.length-1?'done':'redeal'))throw Error('牌局不完整');
    }
    return result(s);
  }
  function view(s, seat, showAll) {
    return {hand:s.hands[seat].slice().sort((a,b)=>rank(a)-rank(b)||a-b),counts:s.hands.map(h=>showAll||h.length<=3?h.length:null), bottom:s.landlord===-1?null:s.bottom, turn:s.turn,phase:s.phase,landlord:s.landlord,bid:s.bid,mult:s.mult,last:s.last,log:s.log};
  }
  function shuffle(random) { const a=Array.from({length:54},(_,i)=>i);for(let i=53;i>0;i--){const j=random(i+1);[a[i],a[j]]=[a[j],a[i]];}return a; }
  return {rank,combo,beats,create,act,result,verify,view,shuffle,BASE,CAP,HOLD};
});
