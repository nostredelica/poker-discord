'use strict';
const crypto = require('crypto');
const createEngine = require('./public/engine.js');
const {allInEquity} = require('./equity.js');
const session = require('./session.js');
const {bestFiveCards, describeHand} = require('./handcards.js');

const START = 1000, DEFAULT_SB = 10, MAX_SB = START / 2, MAX_SEATS = 10, MAX_ROOMS = 200, CHAT_MAX = 120;
const TURN_MS = 25000, AWAY_TURN_MS = 1500, MISSED_TURNS_BEFORE_SIT_OUT = 2;
const LOBBY_GONE_MS = 45000, GAME_GONE_MS = 600000, EMPTY_ROOM_WAIT_SECONDS = 600, MAX_BLIND_TIMER_MINUTES = 60, STALE_SNAPSHOT_MS = 1800000;
const DISCORD_API = 'https://discord.com/api', DISCORD_FIELD_MAX = 200;
const HOST_ONLY = ['start','addbot','rmbot','pause','resume','blinds','blindtimer','sitout','kick','topup'];
const EMOTES = ['👍','😂','😎','😭','🔥','🤔'];
const AVATARS = ['🙂','😺','🐼','🦁','🐯','🐨','🐵','🦄','🐰','🐲'];

function createRooms(settings){
  const cfg = settings || {}, store = cfg.store || null, TEST_SPEEDUP = cfg.speedup || 1;
  const DISCORD_CLIENT_ID = cfg.discordClientId || '', DISCORD_CLIENT_SECRET = cfg.discordClientSecret || '';
  const rooms = new Map();
  const sleep = ms => new Promise(r => setTimeout(r, ms / TEST_SPEEDUP));
  const rid = () => crypto.randomBytes(16).toString('hex');
  const randomCode = (length = 4) => Array.from(crypto.randomBytes(length), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ'[b % 24]).join('');

  function newSeat(o){
    return Object.assign({chips:START, buyins:1, cards:[], bet:0, total:0, folded:false, allIn:false, in:false,
      acted:false, last:'', win:0, handName:'', emote:'', emoteUntil:0, emoteId:0, missed:0, sitOut:false,
      kicked:false, topUp:false, winCards:null}, o);
  }

  function say(room, m, c){
    room.log.push({m, c:c||''}); room.logSeq++;
    if (room.log.length > 40) room.log.shift();
  }

  function createRoom(code){
    const room = {code, phase:'lobby', seats:[], queue:[], clients:new Map(), tokens:new Map(), log:[], logSeq:0, pending:null, seq:0,
      touched:Date.now(), paused:false, pausedAt:0, waiting:false, sb:DEFAULT_SB, blindMins:0, blindEndsAt:0,
      equity:null, canShow:null, showing:null, session:session.create(), discordSeats:new Map(), handStart:null};
    room.sleep = async ms => {
      await sleep(ms);
      while (room.paused && rooms.get(code) === room){
        if (!anyoneOnline(room)) setPaused(room, false); else await sleep(250);
      }
    };
    room.E = createEngine({
      render: () => { updateEquity(room); broadcast(room); },
      sleep: room.sleep,
      randomInt: n => crypto.randomInt(n),
      log: (m, c) => say(room, m, c),
      humanAction: (p, o) => askWithTurnTimer(room, p, o),
    });
    rooms.set(code, room);
    return room;
  }

  function askWithTurnTimer(room, p, o){
    return new Promise(resolve => {
      const total = (p.sitOut ? AWAY_TURN_MS : TURN_MS) / TEST_SPEEDUP;
      const pd = {p, o, key: ++room.seq, total, left: total, deadline: Date.now() + total, timer: null};
      pd.done = a => { if (room.pending !== pd) return; clearTimeout(pd.timer); room.pending = null; resolve(a); };
      pd.expire = () => {
        if (!p.sitOut && ++p.missed >= MISSED_TURNS_BEFORE_SIT_OUT){ p.sitOut = true; say(room, p.name + ' is sitting out', 'h'); }
        pd.done({type: o.toCall ? 'fold' : 'check'});
      };
      if (!room.paused) pd.timer = setTimeout(pd.expire, total);
      room.pending = pd;
      broadcast(room);
    });
  }

  function setPaused(room, on){
    if (room.paused === on) return;
    const pd = room.pending, now = Date.now();
    room.paused = on;
    if (on){
      room.pausedAt = now;
      if (pd){ clearTimeout(pd.timer); pd.left = Math.max(0, pd.deadline - now); }
    } else {
      if (room.blindMins) room.blindEndsAt += now - room.pausedAt;
      if (pd){ pd.deadline = now + pd.left; pd.timer = setTimeout(pd.expire, pd.left); }
    }
    say(room, on ? 'Game paused by the host' : 'Game resumed', 'h');
    broadcast(room);
  }

  function raisePresets(S, o){
    const out = [], full = o.pot + o.toCall;
    if (!o.canRaise) return out;
    const snap = v => v >= o.maxTo ? o.maxTo : Math.min(o.maxTo, Math.max(o.minTo, Math.round(v / S.sb) * S.sb));
    for (const [label, v] of [['Min', o.minTo], ['½ Pot', S.currentBet + full/2], ['¾ Pot', S.currentBet + full*.75], ['Pot', S.currentBet + full], ['All-in', o.maxTo]]){
      const amt = snap(v);
      if (!out.some(r => r.amt === amt)) out.push({label: amt === o.maxTo ? 'All-in' : label, amt});
    }
    return out;
  }

  const isOnline = (room, pid) => !!(room.clients.get(pid) || {}).connected;
  const anyoneOnline = room => [...room.clients.values()].some(c => c.connected);
  const liveHands = room => room.seats.filter(p => p.in && !p.folded);

  function hostId(room){
    const humans = room.seats.filter(p => p.isHuman && !p.kicked);
    return (humans.find(p => isOnline(room, p.id)) || humans[0] || {}).id;
  }

  function updateEquity(room){
    const S = room.E.S, live = liveHands(room);
    if (room.phase !== 'playing' || !S.reveal || live.length < 2 || S.stage === 'showdown'){ room.equity = null; return; }
    const key = S.handNo + ':' + S.board.length;
    if (room.equity && room.equity.key === key) return;
    const result = allInEquity(room.E.evaluate, live.map(p => p.cards), S.board);
    room.equity = {key, by: new Map(live.map((p, i) => [p.id, result[i]]))};
  }

  function viewFor(room, pid){
    const E = room.E, S = E.S, now = Date.now(), playing = room.phase === 'playing';
    const you = room.seats.findIndex(p => p.id === pid);
    const out = {
      room: room.code, phase: room.phase, you, queued: room.queue.some(p => p.id === pid), host: hostId(room) === pid,
      now, paused: room.paused, waiting: room.waiting, maxSeats: MAX_SEATS,
      stage: playing ? S.stage : '', board: playing ? S.board : [], pot: playing ? E.potTotal() : 0,
      dealer: playing ? S.dealer : -1, turn: playing ? S.turn : -1, handNo: playing ? S.handNo : 0,
      sb: playing ? S.sb : room.sb, bb: playing ? S.bb : room.sb*2, nextSb: room.sb,
      blindMins: room.blindMins, blindEndsAt: room.blindMins ? room.blindEndsAt : 0,
      log: room.log, logSeq: room.logSeq,
      ledger: session.ledger(room.session, room.seats, START),
      history: room.session.history,
      players: room.seats.map((p, i) => {
        const cardsVisible = playing && p.cards.length && (i === you || room.showing === p.id || (S.reveal && !p.folded));
        const eq = room.equity && room.equity.by.get(p.id);
        return {name:p.name, av:p.av, bot:!p.isHuman, off:p.isHuman && !isOnline(room, p.id), sitOut:p.sitOut, allIn:p.allIn,
          chips:p.chips, bet:p.bet, folded:p.folded, in:p.in, last:p.last, win:p.win, handName:p.handName,
          cards: cardsVisible ? p.cards : null, nCards: playing && p.in ? p.cards.length : 0, winCards: p.winCards,
          eq: eq ? {win: Math.round(eq.win), tie: Math.round(eq.tie)} : null,
          net: p.chips + p.total - p.buyins*START, emote: p.emoteUntil > now ? p.emote : '', emoteId: p.emoteId};
      }),
    };
    const pd = room.pending;
    if (playing && pd)
      out.timer = {key:pd.key, seat:room.seats.indexOf(pd.p), total:pd.total, endsAt:pd.deadline, left:room.paused ? pd.left : null};
    if (playing && room.canShow === pid && !room.showing) out.canShow = true;
    if (playing && you >= 0){
      const me = room.seats[you];
      if (me.in && !me.folded && me.cards.length){
        const made = describeHand(E.evaluate, me.cards.concat(S.board));
        if (S.board.length >= 3 || made.keyCards.length){
          out.hint = E.handName(made.score);
          out.made = {keys: made.keyCards, tier: made.tier, rank: out.hint === 'Royal Flush' ? 1 : 10 - made.category};
        }
      }
      if (pd && pd.p === me)
        out.opts = {key:pd.key, toCall:pd.o.toCall, allIn:pd.o.toCall >= me.chips, bet:S.currentBet > 0,
                    raises:raisePresets(S, pd.o), canRaise:pd.o.canRaise, minTo:pd.o.minTo, maxTo:pd.o.maxTo, step:S.sb};
    }
    return out;
  }

  function broadcast(room){
    for (const c of room.clients.values())
      if (c.conn) c.conn.send(JSON.stringify(viewFor(room, c.pid)));
  }

  function forgetClient(room, pid){
    const c = room.clients.get(pid);
    if (c && c.conn) c.conn.close();
    room.clients.delete(pid);
    for (const [t, id] of room.tokens) if (id === pid) room.tokens.delete(t);
  }
  function removePlayer(room, pid){
    const i = room.seats.findIndex(p => p.id === pid);
    if (i >= 0){
      if (room.session.history.length) session.recordDeparture(room.session, room.seats[i], START);
      room.seats.splice(i, 1);
      if (i <= room.E.S.dealer) room.E.S.dealer--;
    }
    room.queue = room.queue.filter(p => p.id !== pid);
    forgetClient(room, pid);
  }
  function removeLastBot(room){
    for (let i = room.seats.length - 1; i >= 0; i--)
      if (!room.seats[i].isHuman){ removePlayer(room, room.seats[i].id); return true; }
    return false;
  }
  function closeRoom(room){
    for (const c of room.clients.values()) if (c.conn) c.conn.close();
    if (room.pending) clearTimeout(room.pending.timer);
    rooms.delete(room.code);
    if (store) store.remove(room.code);
  }

  function seatRecord(room, p){
    const chips = room.handStart && room.handStart.has(p.id) ? room.handStart.get(p.id) : p.chips;
    return {id:p.id, name:p.name, av:p.av, style:p.style, isHuman:p.isHuman, chips, buyins:p.buyins,
      sitOut:p.sitOut, missed:p.missed, kicked:p.kicked, topUp:p.topUp};
  }
  function persist(room){
    if (!store || rooms.get(room.code) !== room) return;
    const S = room.E.S;
    store.save({code:room.code, savedAt:Date.now(), phase:room.phase,
      seats:room.seats.map(p => seatRecord(room, p)), queue:room.queue.map(p => seatRecord(room, p)),
      tokens:[...room.tokens], discordSeats:[...room.discordSeats], log:room.log, logSeq:room.logSeq, seq:room.seq,
      sb:room.sb, blindMins:room.blindMins, session:room.session, dealer:S.dealer, handNo:S.handNo});
  }
  function restore(snap){
    if (!snap || Date.now() - snap.savedAt > STALE_SNAPSHOT_MS){
      if (snap && store) store.remove(snap.code);
      return null;
    }
    const room = createRoom(snap.code);
    Object.assign(room, {phase:snap.phase, seats:snap.seats.map(newSeat), queue:snap.queue.map(newSeat),
      tokens:new Map(snap.tokens), discordSeats:new Map(snap.discordSeats), log:snap.log, logSeq:snap.logSeq, seq:snap.seq,
      sb:snap.sb, blindMins:snap.blindMins, session:snap.session});
    for (const pid of room.tokens.values()) room.clients.set(pid, {pid, connected:false, conn:null, gone:Date.now(), lastChat:0});
    if (room.phase === 'playing'){
      Object.assign(room.E.S, {dealer:snap.dealer, handNo:snap.handNo});
      say(room, 'Table restored after a server restart — the unfinished hand was cancelled and bets returned', 'h');
      startGame(room, true);
    }
    return room;
  }

  function kick(room, target){
    say(room, target.name + ' was removed by the host', 'h');
    if (room.phase === 'lobby') return removePlayer(room, target.id);
    target.kicked = true; target.sitOut = true;
    forgetClient(room, target.id);
    if (room.pending && room.pending.p === target) room.pending.done({type:'fold'});
  }

  function dropPlayersWhoLeft(room, goneMs){
    const now = Date.now(); let changed = false;
    for (const [pid, c] of [...room.clients]) if (!c.connected && now - c.gone > goneMs){
      const p = room.seats.find(q => q.id === pid);
      if (p) say(room, p.name + ' left the table', 'h');
      removePlayer(room, pid); changed = true;
    }
    return changed;
  }
  function dropKickedPlayers(room){
    for (const p of room.seats.filter(q => q.kicked)) removePlayer(room, p.id);
  }
  function seatLateJoiners(room){
    while (room.queue.length){
      if (room.seats.length >= MAX_SEATS && !removeLastBot(room)) break;
      const p = room.queue.shift(); room.seats.push(p);
      say(room, p.name + ' sits down with ' + START, 'h');
    }
  }
  function grantTopUpsAndRebuys(room){
    for (const p of room.seats){
      if (p.topUp){ p.topUp = false; p.chips += START; p.buyins++; say(room, p.name + ' is topped up with ' + START, 'h'); }
      else if (p.chips === 0){ p.chips = START; p.buyins++; say(room, p.name + ' sits again with ' + START, 'h'); }
    }
  }
  function applyBlindSchedule(room){
    const S = room.E.S, now = Date.now();
    if (room.blindMins && now >= room.blindEndsAt){
      room.sb = Math.min(room.sb * 2, MAX_SB);
      room.blindEndsAt = now + room.blindMins * 60000;
    }
    if (S.sb !== room.sb){
      S.sb = room.sb; S.bb = room.sb * 2;
      say(room, 'Blinds are now ' + S.sb + ' / ' + S.bb, 'h');
    }
  }

  function botReactions(room){
    const S = room.E.S, pick = a => a[Math.floor(Math.random() * a.length)];
    for (const p of room.seats){
      if (p.isHuman || !p.in) continue;
      let e = '';
      if (p.win > 0){ if (Math.random() < .6) e = pick(['😎','🎉','💰']); }
      else if (p.chips === 0) e = '😭';
      else if (S.reveal && !p.folded && Math.random() < .4) e = pick(['😤','🫠','👏']);
      if (e){ p.emote = e; p.emoteUntil = Date.now() + 2600; p.emoteId = ++room.seq; }
    }
  }

  function markWinningCards(room){
    const S = room.E.S;
    if (!S.reveal || S.board.length < 5) return;
    for (const p of room.seats) if (p.win > 0 && p.in && !p.folded) p.winCards = bestFiveCards(room.E.evaluate, p.cards.concat(S.board));
  }
  function offerShowToUncontestedWinner(room){
    const live = liveHands(room);
    if (!room.E.S.reveal && live.length === 1 && live[0].isHuman && !live[0].kicked) room.canShow = live[0].id;
  }

  function backToLobby(room){
    room.phase = 'lobby'; room.waiting = false; room.equity = null;
    for (const p of room.seats) Object.assign(p, {cards:[], bet:0, total:0, folded:false, allIn:false, in:false, last:'', win:0, handName:'', winCards:null});
    room.seats.push(...room.queue.splice(0, MAX_SEATS - room.seats.length));
    persist(room);
    broadcast(room);
  }

  function startGame(room, resumed){
    runRoom(room, resumed).catch(e => { console.error('room', room.code, e); room.handStart = null; backToLobby(room); });
  }

  async function runRoom(room, resumed){
    const S = room.E.S;
    room.phase = 'playing';
    Object.assign(S, {players:room.seats, startChips:START, sb:room.sb, bb:room.sb*2, blindEvery:0}, resumed ? {} : {dealer:-1, handNo:0});
    if (room.blindMins) room.blindEndsAt = Date.now() + room.blindMins * 60000;
    while (true){
      dropKickedPlayers(room); dropPlayersWhoLeft(room, GAME_GONE_MS); seatLateJoiners(room); grantTopUpsAndRebuys(room);
      persist(room);
      for (let i = 0; i < EMPTY_ROOM_WAIT_SECONDS && !anyoneOnline(room); i++) await sleep(1000);
      if (!anyoneOnline(room)) return closeRoom(room);
      if (room.seats.length < 2) return backToLobby(room);
      if (room.seats.filter(p => !p.sitOut).length < 2){
        room.waiting = true; broadcast(room);
        await room.sleep(1000);
        continue;
      }
      room.waiting = false; room.canShow = null; room.showing = null;
      for (const p of room.seats) p.winCards = null;
      applyBlindSchedule(room);
      room.handStart = new Map(room.seats.map(p => [p.id, p.chips]));
      await room.E.playHand();
      room.handStart = null;
      markWinningCards(room); offerShowToUncontestedWinner(room);
      session.recordHand(room.session, S, room.seats);
      botReactions(room);
      broadcast(room);
      await room.sleep(4000);
    }
  }

  function roomCodeForInstance(instance){
    return 'D' + crypto.createHash('sha256').update(instance).digest('hex').slice(0, 7).toUpperCase();
  }

  async function withVerifiedDiscordIdentity(body){
    const b = Object.assign({}, body);
    delete b.discordId;
    if (typeof b.discordToken !== 'string' || !b.discordToken || b.discordToken.length > DISCORD_FIELD_MAX) return b;
    const r = await fetch(DISCORD_API + '/users/@me', {headers:{Authorization:'Bearer ' + b.discordToken}}).catch(() => null);
    if (!r || !r.ok) return b;
    const user = await r.json();
    b.discordId = String(user.id);
    b.name = user.global_name || user.username || b.name;
    return b;
  }

  async function exchangeDiscordCode(b){
    if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) return [503, {error:'Discord sign-in is not configured'}];
    if (typeof b.code !== 'string' || !b.code || b.code.length > DISCORD_FIELD_MAX) return [400, {error:'Bad code'}];
    const r = await fetch(DISCORD_API + '/oauth2/token', {method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({client_id:DISCORD_CLIENT_ID, client_secret:DISCORD_CLIENT_SECRET, grant_type:'authorization_code', code:b.code})}).catch(() => null);
    const granted = r && r.ok ? await r.json() : null;
    if (!granted || !granted.access_token) return [401, {error:'Discord rejected the sign-in'}];
    return [200, {access_token:granted.access_token}];
  }

  function requestedCode(b){
    const code = String(b.room || '').toUpperCase().trim();
    if (!code && typeof b.instance === 'string' && b.instance && b.instance.length <= DISCORD_FIELD_MAX) return roomCodeForInstance(b.instance);
    return code;
  }

  function join(b){
    let code = requestedCode(b);
    const name = String(b.name || '').replace(/[\u0000-\u001f<>&"]/g, '').trim().slice(0, 14) || 'Player';
    if (!code) do { code = randomCode(); } while (rooms.has(code));
    if (!/^[A-Z0-9]{4,8}$/.test(code)) return [400, {error:'Table code must be 4–8 letters or digits'}];
    let room = rooms.get(code);
    if (!room){
      if (rooms.size >= MAX_ROOMS) return [503, {error:'Server is full, try later'}];
      room = createRoom(code);
    }
    room.touched = Date.now();
    const old = typeof b.token === 'string' ? b.token : '';
    if (room.tokens.has(old)) return [200, {room:code, token:old}];
    const discordSeat = b.discordId && room.discordSeats.get(b.discordId);
    if (discordSeat && room.tokens.has(discordSeat)) return [200, {room:code, token:discordSeat}];
    if (room.seats.filter(p => p.isHuman).length + room.queue.length >= MAX_SEATS) return [409, {error:'Table is full'}];
    if (room.phase === 'lobby' && room.seats.length >= MAX_SEATS) removeLastBot(room);
    const pid = rid(), token = crypto.randomUUID(), everyone = [...room.seats, ...room.queue];
    let unique = name;
    for (let k = 2; everyone.some(p => p.name === unique); k++) unique = name.slice(0, 12) + ' ' + k;
    const seat = newSeat({id:pid, name:unique, isHuman:true, style:{agg:.5, loose:0, bluff:.05},
      av: AVATARS.find(a => !everyone.some(p => p.av === a)) || '🙂'});
    room.clients.set(pid, {pid, connected:false, conn:null, gone:Date.now(), lastChat:0});
    room.tokens.set(token, pid);
    if (b.discordId) room.discordSeats.set(b.discordId, token);
    (room.phase === 'lobby' ? room.seats : room.queue).push(seat);
    persist(room);
    broadcast(room);
    return [200, {room:code, token}];
  }

  function hostAction(room, pid, b){
    const lobby = room.phase === 'lobby';
    const target = room.seats.find(q => q.name === String(b.name || '') && !q.kicked);
    switch (b.type){
      case 'start':
        if (!lobby) return [409, {error:'Game already running'}];
        if (room.seats.length < 2) return [400, {error:'Need 2 seats — add a bot or invite a friend'}];
        startGame(room, false);
        break;
      case 'addbot': {
        if (!lobby) return [409, {error:'Bots join from the lobby'}];
        const bot = room.E.BOTS.find(x => !room.seats.some(p => p.id === 'bot-' + x.name));
        if (!bot || room.seats.length >= MAX_SEATS) return [400, {error:'No more seats for bots'}];
        room.seats.push(newSeat({id:'bot-' + bot.name, name:bot.name, av:bot.av, style:bot.style, isHuman:false}));
        break;
      }
      case 'rmbot':
        if (!lobby) return [409, {error:'Bots leave from the lobby'}];
        removeLastBot(room); break;
      case 'pause': case 'resume':
        if (lobby) return [409, {error:'Nothing to pause yet'}];
        setPaused(room, b.type === 'pause'); break;
      case 'blinds': {
        const sb = Math.floor(Number(b.sb));
        if (!(sb >= 1 && sb <= MAX_SB)) return [400, {error:'Small blind must be 1–' + MAX_SB}];
        room.sb = sb; say(room, 'Host set blinds to ' + sb + ' / ' + sb*2 + ' from the next hand', 'h'); break;
      }
      case 'blindtimer': {
        const mins = Math.floor(Number(b.mins));
        if (!(mins >= 0 && mins <= MAX_BLIND_TIMER_MINUTES)) return [400, {error:'Timer must be 0–' + MAX_BLIND_TIMER_MINUTES + ' minutes'}];
        room.blindMins = mins; room.blindEndsAt = Date.now() + mins * 60000;
        if (room.paused) room.pausedAt = Date.now();
        say(room, mins ? 'Blinds double every ' + mins + ' minutes' : 'Blind timer off', 'h'); break;
      }
      case 'sitout':
        if (!target) return [404, {error:'No such player'}];
        target.sitOut = !target.sitOut; target.missed = 0;
        say(room, target.name + (target.sitOut ? ' is sitting out' : ' is back in'), 'h'); break;
      case 'topup':
        if (!target) return [404, {error:'No such player'}];
        if (lobby) return [409, {error:'Start the game first'}];
        target.topUp = true; say(room, target.name + ' gets ' + START + ' more at the next hand', 'h'); break;
      case 'kick':
        if (!target) return [404, {error:'No such player'}];
        if (target.id === pid) return [400, {error:'You cannot remove yourself'}];
        kick(room, target); break;
    }
    persist(room);
    broadcast(room);
    return [200, {ok:true}];
  }

  function act(b){
    const room = rooms.get(String(b.room || ''));
    const pid = room && room.tokens.get(String(b.token || ''));
    if (!pid) return [404, {error:'You are not at this table'}];
    room.touched = Date.now();
    if (HOST_ONLY.includes(b.type)){
      if (hostId(room) !== pid) return [403, {error:'Only the host can do that'}];
      return hostAction(room, pid, b);
    }
    const me = [...room.seats, ...room.queue].find(q => q.id === pid);
    switch (b.type){
      case 'fold': case 'call': case 'raise': {
        const pd = room.pending;
        if (!pd || pd.p.id !== pid || b.key !== pd.key) return [409, {error:'Not your turn'}];
        if (room.paused) return [409, {error:'Game is paused'}];
        const a = {type:b.type};
        if (b.type === 'raise'){
          a.amount = Math.floor(Number(b.amount));
          if (!Number.isFinite(a.amount)) return [400, {error:'Bad amount'}];
        }
        pd.p.missed = 0;
        pd.done(a); break;
      }
      case 'show':
        if (room.canShow !== pid || !me) return [409, {error:'Nothing to show'}];
        room.showing = pid;
        session.markShown(room.session, room.E.S.handNo, pid, me.cards);
        say(room, me.name + ' shows their cards', 'h'); broadcast(room); break;
      case 'back':
        if (me){ me.sitOut = false; me.missed = 0; broadcast(room); }
        break;
      case 'chat': {
        const c = room.clients.get(pid);
        const text = String(b.text || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, CHAT_MAX);
        if (!me || !text) return [400, {error:'Empty message'}];
        if (Date.now() - c.lastChat < 700) return [429, {error:'Slow down'}];
        c.lastChat = Date.now();
        say(room, me.name + ': ' + text, 'c'); broadcast(room); break;
      }
      case 'emote': {
        const p = room.seats.find(q => q.id === pid);
        if (!EMOTES.includes(b.emote)) return [400, {error:'Unknown emote'}];
        if (p){
          p.emote = b.emote; p.emoteUntil = Date.now() + 2500; p.emoteId = ++room.seq;
          broadcast(room); setTimeout(() => broadcast(room), 2600);
        }
        break;
      }
      default: return [400, {error:'Unknown action'}];
    }
    return [200, {ok:true}];
  }

  function seatedClient(u){
    const room = rooms.get(u.searchParams.get('room') || '');
    const pid = room && room.tokens.get(u.searchParams.get('token') || '');
    const c = pid && room.clients.get(pid);
    return c ? {room, pid, c} : null;
  }

  function attachConnection(room, pid, c, conn){
    if (c.conn) c.conn.close();
    c.conn = conn; c.connected = true; room.touched = Date.now();
    const seat = room.seats.find(p => p.id === pid);
    if (seat && seat.sitOut && seat.missed >= MISSED_TURNS_BEFORE_SIT_OUT){ seat.sitOut = false; seat.missed = 0; }
    broadcast(room);
    return () => {
      if (c.conn !== conn) return;
      c.conn = null; c.connected = false; c.gone = Date.now();
      if (rooms.get(room.code) === room) broadcast(room);
    };
  }

  function sweepLobbiesAndSendHeartbeats(){
    const now = Date.now();
    for (const room of [...rooms.values()]){
      if (room.phase === 'lobby'){
        const changed = dropPlayersWhoLeft(room, LOBBY_GONE_MS);
        if (!room.clients.size && now - room.touched > 60000){ closeRoom(room); continue; }
        if (changed){ persist(room); broadcast(room); }
      }
      for (const c of room.clients.values()) if (c.conn) c.conn.ping();
    }
  }

  const publicConfig = () => ({discordClientId:DISCORD_CLIENT_ID, discordAuth:!!DISCORD_CLIENT_SECRET});
  return {join, act, restore, seatedClient, attachConnection, sweepLobbiesAndSendHeartbeats, requestedCode, randomCode,
    withVerifiedDiscordIdentity, exchangeDiscordCode, publicConfig, size: () => rooms.size};
}

module.exports = createRooms;
