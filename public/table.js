const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const fmt = n => Number(n).toLocaleString('en-US');
const RANK_CH = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'], SUIT_CH = ['♠','♥','♦','♣'];
const EMOTES = ['👍','😂','😎','😭','🔥','🤔'];
const POT_POINT = [50, 63], TABLE_ASPECT = 1.6, CHIP = '<span class="chips"></span>';
const calm = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = {
  get(k){ try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v){ try { localStorage.setItem(k, v); } catch (e) {} },
};
let room = '', token = '', st = null, es = null, ctlKey = '', logSeq = -1, pre = '', raiseAmt = 0, myDeadline = 0;
let keysNotBefore = 0, keyTimer = 0, clockOffset = 0, tab = 'chat', hostKey = '', historyKey = '';
let last = {handNo:-1, boardLen:0, bsig:'', timerKey:'', optsKey:0};
const serverNow = () => Date.now() + clockOffset;
const timeLeft = t => Math.max(0, t.left != null ? t.left : t.endsAt - serverNow());
const miniCard = c => `<span class="mc s${c&3}">${RANK_CH[c>>2]}${SUIT_CH[c&3]}</span>`;
const seatEls = new Map();
const SOCKET_RETRIES = 20;
const pageQuery = new URLSearchParams(location.search);
const inDiscord = location.hostname.endsWith('.discordsays.com') || pageQuery.has('frame_id');
let API = '', discord = null;

const sound = {
  on: store.get('ember-sound') !== '0', ctx: null,
  audio(){
    if (!this.ctx){ const C = window.AudioContext || window.webkitAudioContext; if (C) this.ctx = new C(); }
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  tone(freq, dur, type, vol, delay){
    const c = this.ctx, t = c.currentTime + (delay || 0), o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + dur + .02);
  },
  noise(dur, vol, freq){
    const c = this.ctx, n = Math.floor(c.sampleRate * dur), buf = c.createBuffer(1, n, c.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random()*2 - 1) * (1 - i/n);
    const src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
    src.buffer = buf; f.type = 'bandpass'; f.frequency.value = freq; g.gain.value = vol;
    src.connect(f).connect(g).connect(c.destination); src.start();
  },
  play(name){
    if (!this.on) return;
    try {
      if (!this.audio()) return;
      if (name === 'deal') this.noise(.07, .25, 3200);
      else if (name === 'flip') this.noise(.09, .3, 1700);
      else if (name === 'chip'){ this.tone(2300, .05, 'triangle', .12); this.tone(3100, .04, 'triangle', .09, .04); }
      else if (name === 'check'){ this.tone(150, .06, 'sine', .35); this.tone(130, .06, 'sine', .3, .11); }
      else if (name === 'turn'){ this.tone(880, .16, 'sine', .14); this.tone(1320, .22, 'sine', .1, .09); }
      else if (name === 'tick') this.tone(1050, .03, 'square', .05);
      else if (name === 'win') [523, 659, 784, 1047].forEach((f, i) => this.tone(f, .22, 'triangle', .13, i*.09));
    } catch (e) {}
  },
};

async function post(path, body){
  const r = await fetch(API + path, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}
function flash(msg){ $('info').textContent = msg; }
const act = (type, extra) => post('/api/act', Object.assign({room, token, type}, extra)).catch(e => flash(e.message));

const seatPointCache = {};
function seatPoints(n){
  if (seatPointCache[n]) return seatPointCache[n];
  const RX = 45, RY = 39, STEPS = 720, at = k => { const t = Math.PI/2 + k*2*Math.PI/STEPS; return [50 + RX*Math.cos(t), 50 + RY*Math.sin(t)]; };
  const cum = [0]; let prev = at(0);
  for (let k = 1; k <= STEPS; k++){
    const p = at(k);
    cum.push(cum[k-1] + Math.hypot((p[0]-prev[0])*TABLE_ASPECT, p[1]-prev[1])); prev = p;
  }
  const pts = [];
  for (let i = 0, k = 0; i < n; i++){
    while (cum[k] < cum[STEPS]*i/n) k++;
    pts.push(at(k));
  }
  return seatPointCache[n] = pts;
}

function cardHTML(c, cls, delay){
  return `<span class="card s${c&3} ${cls||''}" data-c="${c}" style="animation-delay:${delay||0}ms">${RANK_CH[c>>2]}<small>${SUIT_CH[c&3]}</small></span>`;
}
function spawnFx(pt, cls){
  const e = document.createElement('div'); e.className = 'fx ' + cls;
  e.style.left = pt[0] + '%'; e.style.top = pt[1] + '%';
  $('fx').appendChild(e); return e;
}
function flyChips(from, to, ms){
  if (calm) return;
  const r = $('table').getBoundingClientRect(), e = spawnFx(from, 'chipfly');
  e.innerHTML = CHIP;
  e.animate([{transform:'translate(-50%,-50%)'},
    {transform:`translate(calc(-50% + ${(to[0]-from[0])/100*r.width}px),calc(-50% + ${(to[1]-from[1])/100*r.height}px))`, opacity:.5}],
    {duration:ms, easing:'ease-in-out'}).onfinish = () => e.remove();
}
function floatUp(pt, text, cls){
  if (calm) return;
  const e = spawnFx(pt, cls); e.textContent = text;
  e.animate([{transform:'translate(-50%,-50%) scale(.5)', opacity:0}, {transform:'translate(-50%,-90%) scale(1.1)', opacity:1, offset:.15},
    {transform:'translate(-50%,-230%)', opacity:0}], {duration:1700, easing:'ease-out'}).onfinish = () => e.remove();
}

function makeSeat(){
  const el = document.createElement('div'), spot = document.createElement('div');
  el.innerHTML = `<div class="hole"></div><div class="plate"><div class="avwrap">
    <svg class="ring" viewBox="0 0 36 36"><circle class="track" cx="18" cy="18" r="16"/><circle class="prog" cx="18" cy="18" r="16"/></svg>
    <span class="av"></span></div><div class="who"><b></b><i></i></div><span class="dbtn" hidden>D</span></div><div class="tag"></div>`;
  spot.className = 'betspot'; spot.hidden = true; spot.innerHTML = CHIP + '<b></b>';
  $('seats').append(el, spot);
  const q = s => el.querySelector(s);
  return {el, spot, hole:q('.hole'), av:q('.av'), name:q('.who b'), chips:q('.who i'), dbtn:q('.dbtn'), tag:q('.tag'), prog:q('.prog'),
    fresh:true, prev:{sig:'', bet:0, win:0, tag:'', last:'', emoteId:0}};
}

function renderSeat(v, p, i, s, pt, ctx){
  const me = i === s.you, live = p.in && !p.folded, [x, y] = pt, prev = v.prev;
  v.el.className = 'seat' + (me?' me':'') + (s.turn===i?' turn':'') + (p.win>0?' won':'') + (p.folded && !ctx.lobby?' folded':'') + (p.off || p.sitOut?' off':'');
  v.el.style.left = x + '%'; v.el.style.top = y + '%';
  v.av.textContent = p.av; v.name.textContent = p.name; v.chips.textContent = fmt(p.chips);
  v.dbtn.hidden = s.dealer !== i;

  const marked = ctx.winSet.size > 0;
  const sig = (p.cards ? 'f' + p.cards.join() : 'b' + (p.folded ? 0 : p.nCards)) + '|' + ctx.winKey;
  if (sig !== prev.sig || v.fresh){
    let anim = '';
    if (!v.fresh){
      if (ctx.newHand && p.nCards) anim = 'dealin';
      else if (p.cards && prev.sig[0] === 'b') anim = 'flip';
    }
    const order = (i - s.dealer - 1 + ctx.n) % ctx.n;
    if (me && anim) keysNotBefore = Date.now() + (anim === 'dealin' ? order*70 + ctx.n*35 + 420 : 500);
    const cards = p.cards || (p.folded ? [] : Array(p.nCards).fill(-1));
    v.hole.style.setProperty('--dx', (50 - x)/100*ctx.rect.width + 'px');
    v.hole.style.setProperty('--dy', (50 - y)/100*ctx.rect.height + 'px');
    v.hole.innerHTML = cards.map((c, k) => {
      const delay = anim === 'dealin' ? order*70 + k*ctx.n*35 : k*90;
      if (c < 0) return `<span class="card back ${anim}" style="animation-delay:${delay}ms"></span>`;
      return cardHTML(c, anim + (marked ? (ctx.winSet.has(c) ? ' hl' : ' dimc') : ''), delay);
    }).join('') + '<span class="eq" hidden></span>' + (me ? '<span class="handpill" hidden></span>' : '');
    prev.sig = sig;
  }
  v.hole.classList.toggle('dim', p.folded);
  const pill = v.hole.querySelector('.handpill');
  if (pill){ pill.hidden = !(s.hint && live); pill.textContent = s.hint || ''; pill.className = 'handpill t' + (s.made ? s.made.tier : 0); }
  const eq = v.hole.querySelector('.eq');
  if (eq){ eq.hidden = !p.eq; if (p.eq) eq.textContent = p.eq.win + '%' + (p.eq.tie ? ' · tie ' + p.eq.tie + '%' : ''); }

  let tag = '', cls = '';
  if (ctx.lobby) tag = p.bot ? 'Bot' : p.off ? 'Away' : 'Ready';
  else if (p.win > 0){ tag = '+' + fmt(p.win) + (p.handName ? ' · ' + p.handName : ''); cls = 'win'; }
  else if (p.handName && live) tag = p.handName;
  else if (p.sitOut) tag = '⏸ Sitting out';
  else if (p.off) tag = '⏸ Reconnecting';
  else if (p.allIn && live){ tag = 'All-in'; cls = 'allin'; }
  else tag = p.last;
  if (tag !== prev.tag){
    v.tag.textContent = tag; v.tag.className = 'tag ' + cls + (tag ? ' on' : '');
    if (tag && !v.fresh && !calm) v.tag.animate([{transform:'scale(.5)', opacity:0}, {transform:'scale(1.15)', opacity:1}, {transform:'scale(1)'}], {duration:220});
    prev.tag = tag;
  }
  if (p.last !== prev.last){ if (p.last === 'Check' && !v.fresh) sound.play('check'); prev.last = p.last; }

  const spotPt = me ? [x - 8, y - 11] : [x + (50 - x)*.36, y + (52 - y)*.36];
  v.spot.style.left = spotPt[0] + '%'; v.spot.style.top = spotPt[1] + '%';
  if (p.bet !== prev.bet){
    if (p.bet > 0){
      v.spot.hidden = false; v.spot.lastChild.textContent = fmt(p.bet);
      if (p.bet > prev.bet && !v.fresh){
        sound.play('chip');
        if (!calm) v.spot.animate([{transform:`translate(calc(-50% + ${(x-spotPt[0])/100*ctx.rect.width}px),calc(-50% + ${(y-spotPt[1])/100*ctx.rect.height}px)) scale(.6)`, opacity:.3},
          {transform:'translate(-50%,-50%)', opacity:1}], {duration:300, easing:'ease-out'});
      }
    } else {
      v.spot.hidden = true;
      if (!v.fresh) flyChips(spotPt, POT_POINT, 350);
    }
    prev.bet = p.bet;
  }
  if (p.win !== prev.win){
    if (p.win > 0 && !v.fresh){
      flyChips(POT_POINT, [x, y], 450);
      setTimeout(() => floatUp([x, y - 9], '+' + fmt(p.win), 'delta'), 350);
      if (me) sound.play('win');
    }
    prev.win = p.win;
  }
  if (p.emoteId !== prev.emoteId){
    if (p.emote && !v.fresh) floatUp([x, y - 7], p.emote, 'emo');
    prev.emoteId = p.emoteId;
  }
  v.fresh = false;
}

function render(){
  const s = st, n = s.players.length, rot = s.you >= 0 ? s.you : 0, pts = seatPoints(n);
  clockOffset = s.now - Date.now();
  const ctx = {n, lobby: s.phase === 'lobby', newHand: s.handNo !== last.handNo, rect: $('table').getBoundingClientRect(), winSet: new Set()};
  s.players.forEach(p => { if (p.winCards) p.winCards.forEach(c => ctx.winSet.add(c)); });
  ctx.winKey = [...ctx.winSet].join();
  if (ctx.newHand){ pre = ''; if (s.handNo > 0 && last.handNo >= 0) sound.play('deal'); }

  const seated = new Set();
  s.players.forEach((p, i) => {
    seated.add(p.name);
    if (!seatEls.has(p.name)) seatEls.set(p.name, makeSeat());
    renderSeat(seatEls.get(p.name), p, i, s, pts[(i - rot + n) % n], ctx);
  });
  for (const [name, v] of seatEls) if (!seated.has(name)){ v.el.remove(); v.spot.remove(); seatEls.delete(name); }

  const bsig = s.board.join() + '|' + [...ctx.winSet].join();
  if (bsig !== last.bsig){
    const from = s.board.length > last.boardLen ? last.boardLen : s.board.length;
    $('board').innerHTML = s.board.map((c, k) =>
      cardHTML(c, (k >= from ? 'flip ' : '') + (ctx.winSet.size ? (ctx.winSet.has(c) ? 'hl' : 'dimc') : ''), k >= from ? (k - from)*110 : 0)).join('');
    if (s.board.length > last.boardLen){
      sound.play('flip');
      keysNotBefore = Date.now() + (s.board.length - from - 1)*110 + 430;
    }
    last.bsig = bsig; last.boardLen = s.board.length;
  }

  glowMadeHand();
  clearTimeout(keyTimer);
  if (Date.now() < keysNotBefore) keyTimer = setTimeout(glowMadeHand, keysNotBefore - Date.now() + 10);

  const t = s.timer, timerKey = t ? t.key + (s.paused ? 'p' : '') : '';
  if (timerKey !== last.timerKey){
    for (const v of seatEls.values()){ v.prog.style.animation = 'none'; v.prog.style.strokeDashoffset = ''; v.prog.style.stroke = ''; }
    if (t && t.total > 2000 && s.players[t.seat]){
      const prog = seatEls.get(s.players[t.seat].name).prog, ms = timeLeft(t), elapsed = t.total - ms;
      if (s.paused){ prog.style.strokeDashoffset = (100.6 * elapsed / t.total).toFixed(1); prog.style.stroke = '#ffd27a'; }
      else {
        prog.getBoundingClientRect();
        prog.style.animation = `ring ${t.total}ms linear ${-elapsed}ms forwards, ringcolor ${t.total}ms linear ${-elapsed}ms forwards, ringpulse .5s ease-in-out ${ms - 5000}ms infinite`;
      }
    }
    last.timerKey = timerKey;
  }

  $('pot').textContent = ctx.lobby ? 'Waiting to start' : s.waiting ? 'Waiting for players…' : s.pot ? 'Pot ' + fmt(s.pot) : '';
  $('stageName').textContent = ctx.lobby ? 'Table ' + s.room : s.paused ? '⏸ Paused' : s.stage;
  $('hostTab').hidden = !s.host;
  if (!s.host && tab === 'host') showTab('chat');
  renderPanes();
  $('info').textContent = `Table ${s.room}` + (s.handNo ? ` · Hand #${s.handNo} · Blinds ${s.sb}/${s.bb}` : '');
  if (s.logSeq !== logSeq){
    logSeq = s.logSeq;
    const el = $('log'); el.innerHTML = s.log.map(l => `<p class="${esc(l.c)}">${esc(l.m)}</p>`).join(''); el.scrollTop = el.scrollHeight;
  }
  last.handNo = s.handNo;
  controls();
}

function glowMadeHand(){
  const s = st;
  if (!s) return;
  const made = s.made && !s.players.some(p => p.winCards) ? s.made : null;
  const keys = new Set(made ? made.keys : []), glow = made && made.tier ? 'k' + made.tier : '';
  const mine = s.you >= 0 && seatEls.get(s.players[s.you].name), stillLanding = Date.now() < keysNotBefore;
  const cardEls = [...$('board').children, ...(mine ? mine.hole.querySelectorAll('.card') : [])];
  for (const el of cardEls){
    if (stillLanding && (el.classList.contains('flip') || el.classList.contains('dealin'))) continue;
    const want = glow && keys.has(+el.dataset.c) ? glow : '';
    for (const k of ['k1','k2','k3']) el.classList.toggle(k, k === want);
  }
}

function showTab(name){
  tab = name;
  $('tabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  for (const n of ['chat','ledger','history','host']) $('pane-' + n).hidden = n !== name;
  hostKey = ''; historyKey = '';
  if (st) renderPanes();
}
function renderPanes(){
  const s = st;
  if (tab === 'ledger'){
    $('pane-ledger').innerHTML = `<table class="ledger"><tr><th>Player</th><th>Stack</th><th title="Buy-ins and rebuys">Buys</th><th title="Profit or loss">Net</th><th title="Hands won">W</th><th title="Biggest pot won">Best</th></tr>` +
      [...s.ledger].sort((a, b) => b.net - a.net).map(r => `<tr class="${r.here?'':'gone'}"><td>${esc(r.av)} ${esc(r.name)}</td><td>${fmt(r.stack)}</td><td>${r.buyins}</td>
        <td class="${r.net>0?'pos':r.net<0?'neg':''}">${r.net>0?'+':''}${fmt(r.net)}</td><td>${r.won}</td><td>${r.big?fmt(r.big):'–'}</td></tr>`).join('') + '</table>';
  } else if (tab === 'history'){
    const key = JSON.stringify(s.history);
    if (key === historyKey) return;
    historyKey = key;
    const hole = cards => cards ? cards.map(miniCard).join('') : '<span class="hid">Hidden</span>';
    $('pane-history').innerHTML = s.history.length ? s.history.map(h => `<div class="hand"><b>Hand #${h.no}</b> · pot ${fmt(h.pot)}
      <div>${h.board.length ? h.board.map(miniCard).join('') : '<span class="hid">No flop</span>'}</div>
      ${h.winners.map(w => `<div class="w">${esc(w.name)} +${fmt(w.amount)}${w.hand ? ' · ' + esc(w.hand) : ''} ${hole(w.cards)}</div>`).join('')}
      ${h.shown.map(p => `<div>${esc(p.name)} · ${esc(p.hand)} ${hole(p.cards)}</div>`).join('')}</div>`).join('') : '<span class="hid">No hands played yet.</span>';
  } else if (tab === 'host' && s.host) renderHostPane(s);
}
function renderHostPane(s){
  const pane = $('pane-host'), focused = document.activeElement;
  const key = JSON.stringify([s.paused, s.nextSb, s.blindMins, s.phase, s.you, s.players.map(p => [p.name, p.sitOut])]);
  if (key === hostKey || (pane.contains(focused) && (focused.tagName === 'INPUT' || focused.tagName === 'SELECT'))) return;
  hostKey = key;
  pane.innerHTML = `<div class="hrow"><button class="b-raise" id="hPause">${s.paused ? '▶ Resume game' : '⏸ Pause game'}</button></div>
    <h3>Blinds</h3>
    <div class="hrow"><label>Small <input type="number" id="hSb" min="1" max="500" value="${s.nextSb}"></label><span>Big ${fmt(s.nextSb*2)}</span><button class="b-q" id="hBlinds">Apply next hand</button></div>
    <div class="hrow"><label>Auto-double <select id="hTimer"><option value="0">off</option><option value="10">every 10 min</option><option value="15">every 15 min</option><option value="20">every 20 min</option></select></label></div>
    <h3>Players</h3>` + s.players.map((p, i) => `<div class="hp"><span>${esc(p.av)} ${esc(p.name)}</span><span>
      <button class="b-q" data-h="sitout" data-n="${esc(p.name)}">${p.sitOut ? 'Sit in' : 'Sit out'}</button><button class="b-q" data-h="topup" data-n="${esc(p.name)}">+1,000</button>${i === s.you ? '' : `<button class="b-q" data-h="kick" data-n="${esc(p.name)}">Kick</button>`}</span></div>`).join('');
  $('hTimer').value = String(s.blindMins);
  $('hPause').onclick = () => act(st.paused ? 'resume' : 'pause');
  $('hBlinds').onclick = () => { $('hSb').blur(); act('blinds', {sb: +$('hSb').value}); };
  $('hTimer').onchange = e => { e.target.blur(); act('blindtimer', {mins: +e.target.value}); };
  pane.querySelectorAll('[data-h]').forEach(b => b.onclick = () => {
    if (b.dataset.h !== 'kick' || inDiscord || confirm('Remove ' + b.dataset.n + ' from the table?')) act(b.dataset.h, {name: b.dataset.n});
  });
}
function paintBlindPill(){
  const pill = $('blindPill'), on = st && st.blindEndsAt && st.phase === 'playing';
  pill.hidden = !on;
  if (!on) return;
  const sec = Math.max(0, Math.ceil((st.blindEndsAt - serverNow()) / 1000));
  pill.textContent = st.paused ? 'Blinds timer paused' : sec ? `Blinds ×2 in ${Math.floor(sec/60)}:${String(sec%60).padStart(2,'0')}` : 'Blinds ×2 next hand';
}

function setRaise(v){
  const o = st.opts;
  v = Math.round(Number(v)) || o.minTo;
  v = v >= o.maxTo ? o.maxTo : Math.min(o.maxTo, Math.max(o.minTo, Math.round(v / o.step) * o.step));
  raiseAmt = v; $('sl').value = v;
  if (document.activeElement !== $('num')) $('num').value = v;
  $('bR').innerHTML = (v >= o.maxTo ? 'All-in ' : o.bet ? 'Raise to ' : 'Bet ') + fmt(v) + '<kbd>R</kbd>';
}

function firePreAction(o){
  const choice = pre; pre = '';
  if (choice === 'cf') return act(o.toCall ? 'fold' : 'call', {key:o.key}), true;
  if (choice === 'call') return act('call', {key:o.key}), true;
  if (choice === 'check' && !o.toCall) return act('call', {key:o.key}), true;
  return false;
}

function controls(){
  const s = st, c = $('controls'), o = s.opts, me = s.you >= 0 ? s.players[s.you] : null;
  const invite = inDiscord ? '' : '<button class="b-q" id="inv">Copy invite link</button>';
  let key, html;
  if (o && o.key !== last.optsKey){
    last.optsKey = o.key; myDeadline = Date.now() + (s.timer ? timeLeft(s.timer) : 0);
    if (pre && firePreAction(o)) return;
    sound.play('turn');
  }
  if (s.phase === 'lobby'){
    key = 'lobby' + s.host + s.players.length;
    html = `<div class="row"><span class="hint grow">Table <b>${esc(s.room)}</b> · ${s.players.length}/${s.maxSeats} seats · everyone starts with 1,000${s.host?'':' · waiting for the host to start'}</span>
      ${invite}${s.host?'<button class="b-q" id="ab">+ Bot</button><button class="b-q" id="rb">− Bot</button><button class="b-raise" id="sg">Start game</button>':''}</div>`;
  } else if (o){
    key = 'turn' + o.key + (s.paused ? 'p' : '');
    html = `<div class="timer"><i style="animation-duration:${s.timer ? timeLeft(s.timer) : 0}ms;animation-play-state:${s.paused?'paused':'running'}"></i></div>
      <div class="row"><span class="hint grow">${s.paused?'Paused by the host · ':''}${o.toCall?`<b>${fmt(o.toCall)}</b> to call`:'Your turn'} · pot ${fmt(s.pot)}</span></div>
      <div class="row acts">
        <button class="b-fold" id="bF">Fold<kbd>F</kbd></button>
        <button class="b-call" id="bC">${o.toCall?(o.allIn?'All-in ':'Call ')+fmt(o.toCall):'Check'}<kbd>C</kbd></button>
        ${o.canRaise?'<button class="b-raise" id="bR"></button>':''}
      </div>
      ${o.canRaise?`<div class="row raiserow">${o.raises.map((r, i) => `<button class="b-q" data-r="${i}">${esc(r.label)}</button>`).join('')}
        <input type="range" id="sl" min="${o.minTo}" max="${o.maxTo}" step="1" value="${o.minTo}">
        <input type="number" id="num" min="${o.minTo}" max="${o.maxTo}" step="${o.step}" inputmode="numeric"></div>`:''}`;
  } else if (s.canShow){
    key = 'show';
    html = `<div class="row"><span class="hint grow">Everyone folded — you take the pot.</span><button class="b-raise" id="sh">Show cards</button></div>`;
  } else if (me && me.sitOut){
    key = 'sitout';
    html = `<div class="row"><span class="hint grow">You are sitting out — your hands auto-fold.</span><button class="b-raise" id="bk">I'm back</button>${invite}</div>`;
  } else if (me && me.in && !me.folded && !me.allIn && s.stage !== 'showdown'){
    key = 'pre' + pre;
    const toggle = (id, label) => `<button class="b-q ${pre===id?'onp':''}" data-pre="${id}">${label}</button>`;
    html = `<div class="row"><span class="hint grow">Queue your move</span>${toggle('cf','Check / Fold')}${toggle('check','Auto-check')}${toggle('call','Call any')}</div>`;
  } else {
    const msg = s.queued ? 'You sit down at the next hand…' : 'Keys: F fold · C check/call · R raise';
    key = 'wait' + msg;
    html = `<div class="row"><span class="hint grow">${msg}</span>${invite}</div>`;
  }
  if (key === ctlKey) return;
  ctlKey = key; c.innerHTML = html;
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('inv', async e => {
    const link = location.origin + location.pathname + '?room=' + room;
    try { await navigator.clipboard.writeText(link); e.target.textContent = 'Copied!'; } catch (err) { prompt('Share this link', link); }
  });
  on('ab', () => act('addbot')); on('rb', () => act('rmbot')); on('sg', () => act('start'));
  on('bk', () => act('back')); on('sh', () => act('show'));
  c.querySelectorAll('[data-pre]').forEach(b => b.onclick = () => { pre = pre === b.dataset.pre ? '' : b.dataset.pre; controls(); });
  if (!o || !$('bF')) return;
  on('bF', () => act('fold', {key:o.key})); on('bC', () => act('call', {key:o.key}));
  if (o.canRaise){
    setRaise(o.minTo);
    on('bR', () => act('raise', {key:o.key, amount:raiseAmt}));
    $('sl').oninput = e => setRaise(e.target.value);
    $('num').oninput = e => setRaise(e.target.value);
    $('num').onchange = () => { $('num').value = raiseAmt; };
    c.querySelectorAll('[data-r]').forEach(b => b.onclick = () => setRaise(o.raises[+b.dataset.r].amt));
  }
}

document.addEventListener('keydown', e => {
  const t = e.target;
  if (!st || !st.opts || !$('overlay').hidden || (t.tagName === 'INPUT' && t.type !== 'range')) return;
  const k = e.key.toLowerCase(), key = st.opts.key;
  if (k === 'f') act('fold', {key});
  else if (k === 'c') act('call', {key});
  else if (k === 'r' && st.opts.canRaise) act('raise', {key, amount:raiseAmt});
});
setInterval(() => {
  const left = myDeadline - Date.now();
  if (st && st.opts && !st.paused && left > 0 && left < 5200) sound.play('tick');
  paintBlindPill();
}, 1000);
$('tabs').querySelectorAll('button').forEach(b => b.onclick = () => showTab(b.dataset.tab));

const HAND_RANKS = [
  ['Royal Flush', 'A K Q J 10, all the same suit', 'As Ks Qs Js Ts', 5],
  ['Straight Flush', 'Five cards in a row, all the same suit', '9h 8h 7h 6h 5h', 5],
  ['Four of a Kind', 'Four cards of the same rank, plus one kicker', 'Qs Qh Qd Qc 4s', 4],
  ['Full House', 'Three of a kind together with a pair', 'Ks Kh Kd 7c 7s', 5],
  ['Flush', 'Any five cards of the same suit', 'Ad Jd 8d 6d 3d', 5],
  ['Straight', 'Five cards in a row, mixed suits', '9s 8h 7d 6c 5s', 5],
  ['Three of a Kind', 'Three cards of the same rank, plus two kickers', '8s 8h 8d Kc 4s', 3],
  ['Two Pair', 'Two different pairs, plus one kicker', 'Js Jd 5h 5c As', 4],
  ['One Pair', 'Two cards of the same rank, plus three kickers', 'Ts Th Ac 8d 4s', 2],
  ['High Card', 'Nothing matches, the highest card plays', 'Ah Js 8d 6c 3s', 0],
];
const exampleCard = text => '23456789TJQKA'.indexOf(text[0]) * 4 + 'shdc'.indexOf(text[1]);
$('rankList').innerHTML = HAND_RANKS.map(([name, about, example, keyCount], i) => `<div class="rk" data-rank="${i + 1}">
  <span class="rkNo">#${i + 1}</span><div class="rkText"><b>${name}</b><span class="rkYou">YOUR HAND</span><p>${about}</p></div>
  <div class="rkCards">${example.split(' ').map((c, k) => cardHTML(exampleCard(c), k < keyCount ? 'rkKey' : 'rkKick')).join('')}</div></div>`).join('');

const ranksOpen = () => $('ranks').classList.contains('open');
let shownRank = -1;
function markMyRank(){
  const mine = st && st.phase === 'playing' && st.made ? st.made.rank : 0;
  if (mine === shownRank) return;
  shownRank = mine;
  $('rankList').querySelectorAll('.rk').forEach(row => {
    const isMine = +row.dataset.rank === mine;
    row.classList.toggle('mine', isMine);
    if (isMine) row.scrollIntoView({block:'nearest', behavior:'smooth'});
  });
}
function toggleRanks(open){
  $('ranks').classList.toggle('open', open);
  $('rankBtn').classList.toggle('onp', open);
  $('rankBtn').setAttribute('aria-expanded', String(open));
  if (open){ shownRank = -1; markMyRank(); }
}
$('rankBtn').onclick = () => toggleRanks(!ranksOpen());
$('rankClose').onclick = () => toggleRanks(false);
document.addEventListener('keydown', e => { if (e.key === 'Escape' && ranksOpen()) toggleRanks(false); });
document.addEventListener('pointerdown', e => {
  if (ranksOpen() && !e.target.closest('#ranks') && !e.target.closest('#rankBtn')) toggleRanks(false);
});

function paintTools(){
  $('sndBtn').textContent = sound.on ? '🔊' : '🔇';
  $('deckBtn').classList.toggle('onp', document.body.classList.contains('four'));
}
$('sndBtn').onclick = () => { sound.on = !sound.on; store.set('ember-sound', sound.on ? '1' : '0'); paintTools(); sound.play('chip'); };
$('deckBtn').onclick = () => { store.set('ember-four', document.body.classList.toggle('four') ? '1' : '0'); paintTools(); };
if (store.get('ember-four') === '1') document.body.classList.add('four');
paintTools();

$('chat').onsubmit = e => {
  e.preventDefault();
  const text = $('chatIn').value.trim();
  if (text && token){ act('chat', {text}); $('chatIn').value = ''; }
};
$('emotes').innerHTML = EMOTES.map(e => `<button class="b-q">${e}</button>`).join('');
$('emotes').querySelectorAll('button').forEach(b => b.onclick = () => { if (token) act('emote', {emote:b.textContent}); });

function onState(text){
  const next = JSON.parse(text);
  if (!next.room) return;
  st = next; render();
  if (ranksOpen()) markMyRank();
}
function connect(){
  if (es) es.close();
  const query = `room=${encodeURIComponent(room)}&token=${encodeURIComponent(token)}`;
  connectSocket(query, 0);
}
function connectSocket(query, failures){
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + API + '/api/ws?' + query);
  let wanted = true;
  es = {close(){ wanted = false; ws.close(); }};
  ws.onmessage = e => { failures = 0; onState(e.data); };
  ws.onclose = () => {
    if (!wanted) return;
    if (failures >= SOCKET_RETRIES) return landing('Connection lost — rejoin the table.');
    flash('Reconnecting…');
    setTimeout(() => { if (wanted) connectSocket(query, failures + 1); }, 1500);
  };
}
async function joinTable(code, name){
  const seatKey = 'ember-token-' + (discord ? discord.instance : code);
  const body = {room:code, name, token:store.get(seatKey) || ''};
  if (discord) Object.assign(body, {instance:discord.instance, discordToken:discord.token});
  const j = await post('/api/join', body);
  room = j.room; token = j.token; store.set(seatKey, token); store.set('ember-token-' + room, token);
  if (!discord) history.replaceState(null, '', '?room=' + room);
  $('overlay').hidden = true; ctlKey = '';
  connect();
}
function landing(err){
  const q = (pageQuery.get('room') || '').toUpperCase();
  $('panel').innerHTML = `<h2>🔥 <span>KONTEN</span> POKERIN</h2>
    <p>Play-money hold'em with friends. ${discord ? 'Everyone in this voice channel shares one table.' : 'Share the link, fill empty seats with bots.'}</p>
    ${err ? `<p class="neg">${esc(err)}</p>` : ''}
    <label>Your name <input id="nm" maxlength="14" placeholder="Name" value="${esc(store.get('ember-name') || '')}"></label>
    ${discord ? '' : `<label>Table code <input id="rc" maxlength="8" placeholder="blank = new table" value="${esc(q)}"></label>`}
    <div class="row"><button class="b-raise" id="go">${discord || q ? 'Join table' : 'Create or join table'}</button></div>`;
  $('overlay').hidden = false;
  const go = async () => {
    const name = $('nm').value.trim() || 'Player';
    store.set('ember-name', name);
    try { await joinTable($('rc') ? $('rc').value.trim().toUpperCase() : '', name); } catch (e) { landing(e.message); }
  };
  $('go').onclick = go;
  $('panel').querySelectorAll('input').forEach(i => i.onkeydown = e => { if (e.key === 'Enter') go(); });
}

async function loadConfig(){
  let r = await fetch('/api/config').catch(() => null);
  if ((!r || !r.ok) && inDiscord){ API = '/.proxy'; r = await fetch(API + '/api/config').catch(() => null); }
  return r && r.ok ? r.json() : {};
}
function loadScript(src){
  return new Promise((loaded, failed) => {
    const s = document.createElement('script');
    s.src = src; s.onload = loaded; s.onerror = () => failed(new Error('could not load ' + src));
    document.head.appendChild(s);
  });
}
async function startInsideDiscord(cfg){
  if (!cfg.discordClientId) return landing('This server has no Discord application configured yet.');
  await loadScript(API + '/discord-sdk.js');
  const sdk = new DiscordEmbedded.DiscordSDK(cfg.discordClientId);
  await sdk.ready();
  discord = {instance: sdk.instanceId, token: ''};
  if (cfg.discordAuth){
    try {
      const {code} = await sdk.commands.authorize({client_id:cfg.discordClientId, response_type:'code', state:'', prompt:'none', scope:['identify']});
      const granted = await post('/api/token', {code});
      await sdk.commands.authenticate({access_token:granted.access_token});
      discord.token = granted.access_token;
    } catch (e) {}
  }
  if (discord.token || store.get('ember-name')){
    try { return await joinTable('', store.get('ember-name') || 'Player'); } catch (e) { return landing(e.message); }
  }
  landing();
}

(async () => {
  const cfg = await loadConfig();
  if (inDiscord) return startInsideDiscord(cfg).catch(e => landing('Discord did not connect: ' + e.message));
  const q = (pageQuery.get('room') || '').toUpperCase();
  if (q && store.get('ember-token-' + q) && store.get('ember-name')){
    try { return await joinTable(q, store.get('ember-name')); } catch (e) {}
  }
  landing();
})();
