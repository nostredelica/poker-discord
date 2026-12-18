'use strict';

const CATEGORY_BASE = 13 ** 5;
const HIGH_CARD = 0;
const USES_ALL_FIVE = new Set([4, 5, 6, 8]);
const GLOW_TIER_BY_CATEGORY = [0, 1, 1, 2, 2, 2, 3, 3, 3];

function bestFiveCards(evaluate, cards){
  if (cards.length <= 5) return cards.slice();
  let best = -1, pick = null;
  const consider = five => { const score = evaluate(five); if (score > best){ best = score; pick = five; } };
  if (cards.length === 6){
    for (let a = 0; a < 6; a++) consider(cards.filter((_, k) => k !== a));
  } else {
    for (let a = 0; a < cards.length; a++) for (let b = a + 1; b < cards.length; b++) consider(cards.filter((_, k) => k !== a && k !== b));
  }
  return pick;
}

function describeHand(evaluate, cards){
  const bestFive = bestFiveCards(evaluate, cards), score = evaluate(bestFive), category = Math.floor(score / CATEGORY_BASE);
  const sameRank = {};
  for (const c of bestFive) sameRank[c >> 2] = (sameRank[c >> 2] || 0) + 1;
  let keyCards = [];
  if (USES_ALL_FIVE.has(category)) keyCards = bestFive.slice();
  else if (category !== HIGH_CARD) keyCards = bestFive.filter(c => sameRank[c >> 2] > 1);
  return {score, category, bestFive, keyCards, tier: GLOW_TIER_BY_CATEGORY[category]};
}

module.exports = {bestFiveCards, describeHand};
