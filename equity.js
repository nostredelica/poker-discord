'use strict';

const MONTE_CARLO_SAMPLES = 6000;

function allInEquity(evaluate, hands, board, samples){
  const used = new Set(board);
  hands.forEach(h => h.forEach(c => used.add(c)));
  const deck = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) deck.push(c);
  const need = 5 - board.length, win = hands.map(() => 0), tie = hands.map(() => 0);
  let total = 0;

  const scoreRunout = extra => {
    const full = board.concat(extra), scores = hands.map(h => evaluate(h.concat(full)));
    const best = Math.max(...scores), sharers = scores.filter(s => s === best).length;
    scores.forEach((s, i) => { if (s === best) (sharers === 1 ? win : tie)[i]++; });
    total++;
  };

  if (need <= 0) scoreRunout([]);
  else if (need === 1) for (const c of deck) scoreRunout([c]);
  else if (need === 2){
    for (let i = 0; i < deck.length; i++) for (let j = i + 1; j < deck.length; j++) scoreRunout([deck[i], deck[j]]);
  } else {
    for (let n = 0; n < (samples || MONTE_CARLO_SAMPLES); n++){
      for (let i = 0; i < need; i++){
        const j = i + Math.floor(Math.random() * (deck.length - i)), t = deck[i];
        deck[i] = deck[j]; deck[j] = t;
      }
      scoreRunout(deck.slice(0, need));
    }
  }
  return hands.map((_, i) => ({win: 100 * win[i] / total, tie: 100 * tie[i] / total}));
}

module.exports = {allInEquity};
