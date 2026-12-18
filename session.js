'use strict';

const HISTORY_LIMIT = 15, DEPARTED_LIMIT = 30;

function create(){
  return {stats: new Map(), departed: [], history: []};
}

function statsFor(session, id){
  if (!session.stats.has(id)) session.stats.set(id, {won: 0, big: 0});
  return session.stats.get(id);
}

function recordHand(session, S, seats){
  const winners = seats.filter(p => p.win > 0);
  for (const p of winners){
    const e = statsFor(session, p.id);
    e.won++; e.big = Math.max(e.big, p.win);
  }
  session.history.unshift({
    no: S.handNo,
    pot: winners.reduce((a, p) => a + p.win, 0),
    board: S.board.slice(),
    winners: winners.map(p => ({id: p.id, name: p.name, amount: p.win, hand: p.handName, cards: S.reveal ? p.cards.slice() : null})),
    shown: S.reveal ? seats.filter(p => p.in && !p.folded && !(p.win > 0)).map(p => ({name: p.name, hand: p.handName, cards: p.cards.slice()})) : [],
  });
  if (session.history.length > HISTORY_LIMIT) session.history.pop();
}

function markShown(session, handNo, id, cards){
  const hand = session.history.find(h => h.no === handNo);
  const winner = hand && hand.winners.find(w => w.id === id);
  if (winner) winner.cards = cards.slice();
}

function ledgerRow(session, p, startChips, here){
  const e = session.stats.get(p.id) || {won: 0, big: 0}, stack = p.chips + p.total;
  return {name: p.name, av: p.av, stack, buyins: p.buyins, net: stack - p.buyins * startChips, won: e.won, big: e.big, here};
}

function recordDeparture(session, p, startChips){
  session.departed.unshift(ledgerRow(session, p, startChips, false));
  if (session.departed.length > DEPARTED_LIMIT) session.departed.pop();
}

function ledger(session, seats, startChips){
  return seats.map(p => ledgerRow(session, p, startChips, true)).concat(session.departed);
}

module.exports = {create, recordHand, markShown, recordDeparture, ledger};
