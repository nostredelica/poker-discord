'use strict';
const assert = require('assert');
const createEngine = require('./public/engine.js');
const {allInEquity} = require('./equity.js');
const {describeHand} = require('./handcards.js');
const createRooms = require('./rooms.js');

const E = createEngine({render(){}, sleep: async () => {}, log(){}, humanAction: async p => E.botDecide(p)});
const card = s => '23456789TJQKA'.indexOf(s[0]) * 4 + 'shdc'.indexOf(s[1]);
const cards = s => s ? s.split(' ').map(card) : [];
const beats = (a, b) => E.evaluate(cards(a)) > E.evaluate(cards(b));
const near = (actual, expected, tolerance, label) =>
  assert(Math.abs(actual - expected) <= tolerance, `${label}: got ${actual.toFixed(2)}, expected ${expected} ± ${tolerance}`);

function handRankingOrder(){
  assert(beats('As Ks Qs Js Ts 2d 3c', '9s 9h 9d 9c Ad 2d 3c'), 'straight flush beats quads');
  assert(beats('9s 9h 9d 9c Ad', 'Ks Kh Kd 2c 2d'), 'quads beat full house');
  assert(beats('Ks Kh Kd 2c 2d', 'As 9s 7s 4s 2s'), 'full house beats flush');
  assert(beats('As 9s 7s 4s 2s', '5d 6c 7h 8s 9d'), 'flush beats straight');
  assert(beats('2d 3c 4h 5s 6d', 'As 2d 3c 4h 5s'), 'six-high straight beats the wheel');
  assert(beats('As 2d 3c 4h 5s Kd Kc', 'Ad Ah Ac 7d 9s'), 'wheel beats trips');
  assert(beats('Ad Ah Kc Kd 9s 9c 2d', 'Ad Ah Kc Kd 8s 8c 2d'), 'two pair uses the best kicker');
  assert.strictEqual(E.evaluate(cards('Ks Kh Kd 2c 2d 2h 7s')), E.evaluate(cards('Ks Kh Kd 2c 2d 9h 7s')), 'full house ignores spare cards');
  assert.strictEqual(E.handName(E.evaluate(cards('As Ks Qs Js Ts'))), 'Royal Flush');
}

function acesAgainstKingsPreflop(){
  const [aces, kings] = allInEquity(E.evaluate, [cards('As Ah'), cards('Kd Kc')], [], 20000);
  near(aces.win, 82, 2, 'AA win');
  near(kings.win, 18, 2, 'KK win');
}

function flushDrawOnTheTurnIsExact(){
  const [hero, villain] = allInEquity(E.evaluate, [cards('As Ks'), cards('Qd Qc')], cards('2s 7s 9d 3h'));
  near(hero.win, 100 * 15 / 44, 1e-9, 'fifteen outs of forty-four');
  near(villain.win, 100 * 29 / 44, 1e-9, 'villain holds otherwise');
  assert.strictEqual(hero.tie, 0);
}

function flushDrawOnTheFlopIsEnumerated(){
  const [hero, villain] = allInEquity(E.evaluate, [cards('As Ks'), cards('Qd Qc')], cards('2s 7s 9d'));
  near(hero.win + villain.win + hero.tie, 100, 1e-9, 'every runout is counted once');
  assert(hero.win > 50 && hero.win < 60, 'flush draw with two overcards is a small favourite, got ' + hero.win.toFixed(2));
  const turnBrick = allInEquity(E.evaluate, [cards('As Ks'), cards('Qd Qc')], cards('2s 7s 9d 3h'))[0];
  assert(turnBrick.win < hero.win, 'missing the turn lowers the draw');
}

function finishedBoardIsDecided(){
  const [hero, villain] = allInEquity(E.evaluate, [cards('As Ks'), cards('Qd Qc')], cards('2s 7s 9d 3h 4s'));
  assert.deepStrictEqual([hero.win, villain.win], [100, 0]);
  const split = allInEquity(E.evaluate, [cards('2h 3h'), cards('2d 3d')], cards('As Ks Qs Js Ts'));
  assert.deepStrictEqual(split.map(r => r.tie), [100, 100]);
}

function keyCardsAreOnlyTheCardsThatMakeTheHand(){
  const keys = (hole, board) => describeHand(E.evaluate, cards(hole).concat(cards(board))).keyCards.slice().sort((x, y) => x - y);
  const exactly = s => cards(s).sort((x, y) => x - y);
  assert.deepStrictEqual(keys('Ah 9s', 'As 7d 2c'), exactly('Ah As'), 'a pair lights two cards');
  assert.deepStrictEqual(keys('Ah 9s', 'As 9d 2c Kh'), exactly('Ah As 9s 9d'), 'two pair lights four cards');
  assert.deepStrictEqual(keys('7h 7s', '7d Kc 2c'), exactly('7h 7s 7d'), 'trips light three cards');
  assert.deepStrictEqual(keys('Kh Ks', ''), exactly('Kh Ks'), 'a pocket pair lights before the flop');
  assert.deepStrictEqual(keys('Ah 9s', ''), [], 'unpaired hole cards stay dark');
  assert.deepStrictEqual(keys('Ah 9s', 'Ks 7d 2c'), [], 'high card stays dark');
  assert.deepStrictEqual(keys('As 9s', 'Ks 7s 2s 3d Qh'), exactly('As 9s Ks 7s 2s'), 'a flush lights its five cards');
  assert.deepStrictEqual(keys('9h 9s', '9d 9c Kc 2d 3d'), exactly('9h 9s 9d 9c'), 'quads leave the kicker dark');
  const full = describeHand(E.evaluate, cards('Ah Ad Ks Kd 2c 7h Kc'));
  assert.strictEqual(full.bestFive.length, 5);
  assert.strictEqual(full.tier, 3);
  assert.strictEqual(describeHand(E.evaluate, cards('Ah 9s As 7d 2c')).tier, 1);
  assert.strictEqual(describeHand(E.evaluate, cards('5h 6s 7d 8c 9c')).tier, 2);
}

async function chipsAreConservedAcrossWholeGames(){
  for (let game = 0; game < 40; game++){
    const bots = 1 + game % 5, total = (bots + 1) * 1000;
    E.setupPlayers(bots, 1000, 'Tester', true);
    while (E.S.players.filter(p => p.chips > 0).length > 1){
      await E.playHand();
      assert.strictEqual(E.S.players.reduce((a, p) => a + p.chips, 0), total, 'chips leaked in hand ' + E.S.handNo);
    }
  }
}

async function sittingOutPlayersAreNotDealtIn(){
  E.setupPlayers(3, 1000, 'Tester', true);
  E.S.players[1].sitOut = true;
  await E.playHand();
  assert.strictEqual(E.S.players[1].in, false);
  assert.strictEqual(E.S.players[1].chips, 1000);
}

async function tableSurvivesARestartWithBetsReturned(){
  const saved = [], pause = ms => new Promise(r => setTimeout(r, ms));
  const running = createRooms({speedup:400, store:{save: s => saved.push(structuredClone(s)), remove(){}}});
  const seat = running.join({name:'Ann'})[1];
  const act = (tables, type, extra) => tables.act(Object.assign({room:seat.room, token:seat.token, type}, extra))[0];
  for (let i = 0; i < 3; i++) assert.strictEqual(act(running, 'addbot'), 200);
  const online = running.seatedClient(new URL('http://table/?room=' + seat.room + '&token=' + seat.token));
  running.attachConnection(online.room, online.pid, online.c, {send(){}, ping(){}, close(){}});
  assert.strictEqual(act(running, 'start'), 200);
  for (let i = 0; i < 60; i++){ await pause(5); assert.strictEqual(act(running, 'blinds', {sb:10}), 200); }
  assert(saved.length > 60, 'every change is saved');
  for (const snap of saved){
    const chips = snap.seats.reduce((a, p) => a + p.chips, 0), bought = snap.seats.reduce((a, p) => a + p.buyins, 0);
    assert.strictEqual(chips, bought * 1000, 'a saved table holds every chip that was bought in');
  }
  const last = saved[saved.length - 1];
  assert.strictEqual(last.phase, 'playing');
  assert(last.handNo > 2, 'hands were being played while saving');
  const restarted = createRooms({speedup:400});
  assert(restarted.restore(last), 'a fresh snapshot is restored');
  assert.strictEqual(restarted.join({room:seat.room, token:seat.token})[1].token, seat.token, 'the old seat is still held');
  assert.strictEqual(act(restarted, 'chat', {text:'back'}), 200);
  assert.strictEqual(createRooms({}).restore(Object.assign({}, last, {savedAt:0})), null, 'an abandoned table is not revived');
}

(async () => {
  const tests = [handRankingOrder, acesAgainstKingsPreflop, flushDrawOnTheTurnIsExact, flushDrawOnTheFlopIsEnumerated,
    finishedBoardIsDecided, keyCardsAreOnlyTheCardsThatMakeTheHand, chipsAreConservedAcrossWholeGames, sittingOutPlayersAreNotDealtIn,
    tableSurvivesARestartWithBetsReturned];
  for (const t of tests){ await t(); console.log('ok  ' + t.name); }
  console.log(tests.length + ' tests passed');
  process.exit(0);
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
