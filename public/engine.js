// KONTEN POKERIN hold'em engine. Shared by the solo page (browser) and the multiplayer server (Node).
// hooks: render(), sleep(ms) -> Promise, log(msg, cls), humanAction(player, options) -> Promise<action>
(function(root){
function createEngine(hooks){
const {render,sleep,log,humanAction}=hooks;
const randomInt=hooks.randomInt||(n=>Math.floor(Math.random()*n));
const RANK_CH = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
const RANK_NAME = ['Twos','Threes','Fours','Fives','Sixes','Sevens','Eights','Nines','Tens','Jacks','Queens','Kings','Aces'];
const RANK_ONE = ['Two','Three','Four','Five','Six','Seven','Eight','Nine','Ten','Jack','Queen','King','Ace'];
const SUIT_CH = ['♠','♥','♦','♣'];
const BOTS = [
  {name:'Marlow',  av:'🦊', style:{agg:.75, loose:.04,  bluff:.12}},
  {name:'Juniper', av:'🦉', style:{agg:.40, loose:-.04, bluff:.03}},
  {name:'Biscuit', av:'🐻', style:{agg:.30, loose:.07,  bluff:.05}},
  {name:'Dax',     av:'🐸', style:{agg:.85, loose:.00,  bluff:.09}},
  {name:'Pemberly',av:'🐙', style:{agg:.55, loose:-.02, bluff:.06}},
];
const BLIND_EVERY = 8;

const S = {players:[], deck:[], board:[], dealer:-1, currentBet:0, minRaise:0, sb:10, bb:20,
           handNo:0, stage:'', turn:-1, reveal:false, startChips:1000};

function setupPlayers(nBots, chips, humanName, allBots){
  S.players = [{name:humanName||'You', av:'🙂', isHuman:!allBots, style:{agg:.5,loose:0,bluff:.05}}]
    .concat(BOTS.slice(0,nBots).map(b=>({...b,isHuman:false})));
  S.players.forEach(p=>Object.assign(p,{chips,cards:[],bet:0,total:0,folded:false,allIn:false,in:false,acted:false,last:'',win:0,handName:''}));
  S.startChips = chips; S.sb = Math.max(1,Math.round(chips/100)); S.bb = S.sb*2;
  S.blindEvery = BLIND_EVERY; S.dealer = -1; S.handNo = 0; S.board = []; S.stage = ''; S.turn = -1; S.reveal = false;
}

// ---- hand evaluation: returns a comparable number, higher is better ----
function evaluate(cs){
  const rc=new Array(13).fill(0), sm=[0,0,0,0], sc=[0,0,0,0]; let all=0;
  for(const c of cs){const r=c>>2,s=c&3; rc[r]++; sm[s]|=1<<r; sc[s]++; all|=1<<r;}
  const pack=(cat,a)=>{let v=cat; for(let i=0;i<5;i++) v=v*13+(a[i]||0); return v;};
  const strHi=m=>{for(let h=12;h>=4;h--) if(((m>>(h-4))&31)===31) return h; return (m&0x100F)===0x100F?3:-1;};
  const top=(m,k)=>{const a=[]; for(let r=12;r>=0&&a.length<k;r--) if((m>>r)&1) a.push(r); return a;};
  let fs=-1; for(let s=0;s<4;s++) if(sc[s]>=5) fs=s;
  if(fs>=0){const h=strHi(sm[fs]); if(h>=0) return pack(8,[h]);}
  let quad=-1; const trips=[], pairs=[];
  for(let r=12;r>=0;r--){ if(rc[r]===4) quad=r; else if(rc[r]===3) trips.push(r); else if(rc[r]===2) pairs.push(r); }
  if(quad>=0) return pack(7,[quad, top(all&~(1<<quad),1)[0]]);
  if(trips.length && (trips.length>1||pairs.length))
    return pack(6,[trips[0], Math.max(trips.length>1?trips[1]:-1, pairs.length?pairs[0]:-1)]);
  if(fs>=0) return pack(5,top(sm[fs],5));
  const h=strHi(all); if(h>=0) return pack(4,[h]);
  if(trips.length) return pack(3,[trips[0],...top(all&~(1<<trips[0]),2)]);
  if(pairs.length>=2) return pack(2,[pairs[0],pairs[1],top(all&~(1<<pairs[0])&~(1<<pairs[1]),1)[0]]);
  if(pairs.length) return pack(1,[pairs[0],...top(all&~(1<<pairs[0]),3)]);
  return pack(0,top(all,5));
}
function handName(score){
  const d=[]; let v=score; for(let i=0;i<5;i++){d.unshift(v%13); v=Math.floor(v/13);}
  switch(v){
    case 8: return d[0]===12?'Royal Flush':'Straight Flush, '+RANK_ONE[d[0]]+' high';
    case 7: return 'Four '+RANK_NAME[d[0]];
    case 6: return 'Full House, '+RANK_NAME[d[0]]+' over '+RANK_NAME[d[1]];
    case 5: return 'Flush, '+RANK_ONE[d[0]]+' high';
    case 4: return 'Straight, '+RANK_ONE[d[0]]+' high';
    case 3: return 'Three '+RANK_NAME[d[0]];
    case 2: return 'Two Pair, '+RANK_NAME[d[0]]+' & '+RANK_NAME[d[1]];
    case 1: return 'Pair of '+RANK_NAME[d[0]];
    default: return RANK_ONE[d[0]]+' high';
  }
}

// Monte Carlo win share against nOpp random hands
function equity(hole, board, nOpp, iters){
  const used=new Set([...hole,...board]), rest=[];
  for(let c=0;c<52;c++) if(!used.has(c)) rest.push(c);
  const needB=5-board.length, need=needB+2*nOpp; let win=0;
  for(let it=0;it<iters;it++){
    for(let i=0;i<need;i++){const j=i+Math.floor(Math.random()*(rest.length-i)); const t=rest[i]; rest[i]=rest[j]; rest[j]=t;}
    const b=board.concat(rest.slice(0,needB)), my=evaluate(hole.concat(b));
    let res=1;
    for(let o=0;o<nOpp;o++){
      const os=evaluate([rest[needB+2*o],rest[needB+2*o+1]].concat(b));
      if(os>my){res=0;break;} if(os===my) res=.5;
    }
    win+=res;
  }
  return win/iters;
}

const inHand = () => S.players.filter(p=>p.in&&!p.folded);
const canAct = p => p.in&&!p.folded&&!p.allIn;
const potTotal = () => S.players.reduce((a,p)=>a+p.total,0);
function nextIn(i){const n=S.players.length; for(let k=1;k<=n;k++){const j=(i+k)%n; if(S.players[j].in) return j;} return i;}
function put(p,amt){amt=Math.min(amt,p.chips); p.chips-=amt; p.bet+=amt; p.total+=amt; if(p.chips===0) p.allIn=true;}

function options(p){
  const toCall=Math.min(S.currentBet-p.bet,p.chips);
  const others=S.players.filter(o=>o!==p&&o.in&&!o.folded);
  const maxTo=p.bet+p.chips;
  return {toCall, pot:potTotal(), maxTo, minTo:Math.min(S.currentBet+S.minRaise,maxTo),
          canRaise:p.chips>toCall&&others.some(canAct), nOpp:others.length};
}

function botDecide(p){
  const o=options(p), {toCall,pot,canRaise}=o, {agg,loose,bluff}=p.style, r=Math.random();
  const raiseTo=x=>({type:'raise',amount:Math.max(o.minTo,Math.min(o.maxTo,Math.round(x/S.sb)*S.sb))});
  const call={type:'call'}, fold={type:'fold'}, check={type:'check'};
  if(S.stage==='preflop'){
    const hs=equity(p.cards,[],1,400)+loose;
    if(S.currentBet<=S.bb){
      if(hs>.62&&canRaise&&r<.55+agg*.4) return raiseTo(S.bb*(2.5+Math.random()*1.5));
      if(toCall===0) return check;
      return hs>.5?call:fold;
    }
    const frac=toCall/Math.max(1,p.chips);
    if(hs>.74) return canRaise&&r<agg?raiseTo(S.currentBet*3):call;
    if(hs>.66&&frac<=.4) return call;
    if(hs>.56&&frac<=.12) return call;
    return toCall===0?check:fold;
  }
  let eq=equity(p.cards,S.board,Math.min(o.nOpp,3),300);
  if(toCall===0){
    if(canRaise){
      if(eq>.62&&r<.5+agg*.5) return raiseTo(S.currentBet+pot*(.45+Math.random()*.4));
      if(eq>.42&&r<agg*.35) return raiseTo(S.currentBet+pot*.4);
      if(r<bluff) return raiseTo(S.currentBet+pot*.55);
    }
    return check;
  }
  eq-=Math.min(.15,.2*toCall/Math.max(1,pot));
  const odds=toCall/(pot+toCall);
  if(eq>.72&&canRaise&&r<agg+.15) return raiseTo(S.currentBet+(pot+toCall)*(.6+Math.random()*.4));
  if(eq+loose>odds+.04) return call;
  if(canRaise&&r<bluff*.3) return raiseTo(S.currentBet+pot*.7);
  return fold;
}

function applyAction(p,a){
  const o=options(p);
  if(a.type==='raise'&&(!o.canRaise||a.amount<=S.currentBet)) a={type:'call'};
  if(a.type==='fold'&&o.toCall===0) a={type:'check'};
  if(a.type==='fold'){p.folded=true; p.last='Fold';}
  else if(a.type==='check'||o.toCall===0&&a.type==='call'){p.last='Check';}
  else if(a.type==='call'){put(p,o.toCall); p.last=p.allIn?'All-in':'Call '+o.toCall;}
  else{
    const to=Math.min(Math.max(a.amount,o.minTo),o.maxTo), opened=S.currentBet===0;
    put(p,to-p.bet);
    const inc=to-S.currentBet; if(inc>=S.minRaise) S.minRaise=inc;
    S.currentBet=to;
    S.players.forEach(q=>{if(q!==p) q.acted=false;});
    p.last=p.allIn?'All-in '+to:(opened?'Bet ':'Raise to ')+to;
  }
  p.acted=true;
  log(p.name+': '+p.last);
}

async function bettingRound(start){
  let i=start; const n=S.players.length;
  while(true){
    if(inHand().length<=1) break;
    const need=S.players.filter(p=>canAct(p)&&(!p.acted||p.bet<S.currentBet));
    if(!need.length) break;
    const actors=S.players.filter(canAct);
    if(actors.length===1&&actors[0].bet>=S.currentBet) break;
    const p=S.players[i];
    if(need.includes(p)){
      S.turn=i; render();
      let a;
      if(p.isHuman) a=await humanAction(p,options(p));
      else{ await sleep(S.players.some(q=>q.isHuman&&canAct(q))?800:350); a=botDecide(p); }
      applyAction(p,a);
      S.turn=-1; render();
    }
    i=(i+1)%n;
  }
  S.turn=-1;
}

function buildPots(){
  const live=inHand();
  const levels=[...new Set(live.map(p=>p.total))].sort((a,b)=>a-b);
  const pots=[]; let prev=0;
  for(const L of levels){
    let amount=0; for(const p of S.players) amount+=Math.min(p.total,L)-Math.min(p.total,prev);
    if(amount>0) pots.push({amount, elig:live.filter(p=>p.total>=L)});
    prev=L;
  }
  let extra=0; for(const p of S.players) extra+=Math.max(0,p.total-prev);
  if(extra&&pots.length) pots[pots.length-1].amount+=extra;
  return pots;
}

async function showdown(){
  // return any uncalled part of the biggest bet
  const sorted=[...S.players].sort((a,b)=>b.total-a.total);
  if(sorted.length>1&&sorted[0].total>sorted[1].total){
    const d=sorted[0].total-sorted[1].total; sorted[0].total-=d; sorted[0].chips+=d; if(sorted[0].chips>0) sorted[0].allIn=false;
  }
  S.players.forEach(p=>p.bet=0);
  const live=inHand(), contested=live.length>1;
  if(contested){
    S.reveal=true;
    for(const p of live){p.score=evaluate(p.cards.concat(S.board)); p.handName=handName(p.score);}
  }
  for(const pot of buildPots()){
    let winners=pot.elig;
    if(contested){const best=Math.max(...pot.elig.map(p=>p.score)); winners=pot.elig.filter(p=>p.score===best);}
    const share=Math.floor(pot.amount/winners.length);
    winners.forEach(p=>p.win+=share);
    winners[0].win+=pot.amount-share*winners.length;
  }
  for(const p of S.players){
    if(p.win>0){p.chips+=p.win; log(p.name+' wins '+p.win+(p.handName?' — '+p.handName:''),'w');}
    p.total=0;
  }
  S.stage='showdown'; render();
}

async function playHand(){
  S.handNo++;
  if(S.blindEvery&&S.handNo>1&&(S.handNo-1)%S.blindEvery===0){
    S.sb=Math.max(S.sb+1,Math.round(S.sb*1.5/5)*5); S.bb=S.sb*2;
    log('Blinds go up: '+S.sb+' / '+S.bb,'h');
  }
  for(const p of S.players)
    Object.assign(p,{cards:[],bet:0,total:0,folded:false,allIn:false,in:p.chips>0&&!p.sitOut,acted:false,last:'',win:0,handName:'',score:0});
  S.board=[]; S.reveal=false; S.stage='preflop'; S.turn=-1;
  log('Hand #'+S.handNo,'h');
  S.dealer=nextIn(S.dealer);
  S.deck=[...Array(52).keys()];
  for(let i=51;i>0;i--){const j=randomInt(i+1); [S.deck[i],S.deck[j]]=[S.deck[j],S.deck[i]];}
  const n=S.players.filter(p=>p.in).length;
  const sbI=n===2?S.dealer:nextIn(S.dealer), bbI=nextIn(sbI);
  put(S.players[sbI],S.sb); S.players[sbI].last='Small blind';
  put(S.players[bbI],S.bb); S.players[bbI].last='Big blind';
  S.currentBet=S.bb; S.minRaise=S.bb;
  for(const p of S.players) if(p.in) p.cards=[S.deck.pop(),S.deck.pop()];
  render(); await sleep(600);
  await bettingRound(nextIn(bbI));
  for(const [stage,count] of [['flop',3],['turn',1],['river',1]]){
    if(inHand().length<=1) break;
    for(const p of S.players){p.bet=0; p.acted=false; if(canAct(p)) p.last='';}
    S.currentBet=0; S.minRaise=S.bb;
    if(!S.reveal&&S.players.filter(canAct).length<2){ S.reveal=true; render(); await sleep(1500); }
    S.stage=stage;
    for(let k=0;k<count;k++) S.board.push(S.deck.pop());
    render(); await sleep(S.reveal?1300:700);
    if(!S.reveal) await bettingRound(nextIn(S.dealer));
  }
  await showdown();
}
return {S,BOTS,setupPlayers,evaluate,handName,equity,inHand,canAct,potTotal,options,botDecide,playHand};
}
if(typeof module!=='undefined'&&module.exports) module.exports=createEngine; else root.createEngine=createEngine;
})(typeof globalThis!=='undefined'?globalThis:this);
