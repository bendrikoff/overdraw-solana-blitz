import test from 'node:test';
import assert from 'node:assert/strict';
import {createRoundGame, applyRoundAction, roundAudit, roundView} from './blitz-round-engine.js';

const ordered = ['♠','♥','♦','♣'].flatMap(suit =>
  ['A','2','3','4','5','6','7','8','9','10','J','Q','K'].map(rank => ({rank, suit})));
function makeGame(prefix = [], options = {}) {
  const fullDeck = [...prefix, ...ordered.map(c => c.rank + c.suit).filter(k => !prefix.includes(k))]
    .map(key => ({rank: key.slice(0, -1), suit: key.slice(-1)}));
  return createRoundGame(fullDeck, options);
}
function act(game, action, index) {
  return applyRoundAction(game, {who: action === 'auto' ? 'bot' : 'player', action, index, revision: game.revision});
}

test('public round exposes only known indexed cards and keeps the audit private until terminal play', () => {
  const state = makeGame();
  const view = roundView(state);
  assert.deepEqual(view.bot.hand, [null,null,null]);
  assert.deepEqual(view.observed.map(c => c.index), [0,2,4]);
  assert.equal(view.remaining, 46);
  assert.equal(view.winner, null);
  assert.equal('deck' in view, false);
  assert.equal('drawOwners' in view, false);
  assert.throws(() => roundAudit(state), {status:409});
  view.player.hand[0].rank = 'Q';
  assert.equal(roundView(state).player.hand[0].rank, 'A');
  const afterSwap = act(state, 'swap', 0);
  assert.equal(afterSwap.revision, 1);
  assert.equal(afterSwap.turn, 'bot');
  assert.deepEqual(afterSwap.player.hand.map(c => c.index), [2,4,6]);
  assert.deepEqual(afterSwap.observed.map(c => c.index), [0,2,4,6]);
  const afterBot = act(state, 'auto');
  assert.deepEqual(afterBot.bot.hand, [null,null,null]);
  assert.equal(afterBot.bot.table.length, 1);
  assert.ok(afterBot.observed.some(c => c.index === afterBot.bot.table[0].index));
  assert.ok(!afterBot.observed.some(c => c.index === 7));
  const revealed = act(state, 'ability');
  assert.deepEqual(revealed.bot.hand, state.bot.hand);
  assert.ok(revealed.observed.some(c => c.index === 7));
  assert.equal(revealed.turn, 'player');
  assert.equal(revealed.remaining, afterBot.remaining);
});

test('malformed indices, stale commands, unauthorised bot choices and unavailable abilities are atomic', () => {
  const state = makeGame([], {playerAbility: 'rewind', botAbility: 'rewind'});
  const before = structuredClone(state);
  for (const bad of [
    {who: 'bot', action: 'play', index: 0, revision: 0},
    {who: 'bot', action: 'auto', revision: 0},
    {who: 'player', action: 'play', index: '0', revision: 0},
    {who: 'player', action: 'play', index: -1, revision: 0},
    {who: 'player', action: 'swap', index: 3, revision: 0},
    {who: 'player', action: 'stand', revision: 1},
    {who: 'player', action: 'ability', revision: 0},
    {who: 'player', action: 'ability', id: 'eye', revision: 0}
  ]) {
    assert.throws(() => applyRoundAction(state, bad));
    assert.deepEqual(state, before);
  }
  act(state, 'play', 0);
  act(state, 'auto');
  const after = act(state, 'ability');
  assert.equal(after.player.table.length, 0);
  assert.equal(after.observed[0].index, 0);
});

test('bot decisions survive serialized reload; final audit covers every consumed position and winner reward', () => {
  let state = makeGame(['10♠','2♣','A♠','3♣','8♦','4♣'], {playerAbility:'stake', botAbility:'eye', difficulty:'hard'});
  const starting = roundView(state);
  act(state, 'ability');
  assert.equal(state.roundValue, 2);
  act(state, 'play', 0);
  let bot = act(state, 'auto');
  assert.equal(bot.turn, 'bot');
  assert.equal(bot.bot.reveal, true);
  assert.deepEqual(bot.bot.hand, [null,null,null]);
  act(state, 'auto');
  act(state, 'play', 0);
  assert.equal(state.player.stopped, true);
  let iterations = 0;
  while (!state.done && iterations++ < 30) {
    const resumed = JSON.parse(JSON.stringify(state));
    const live = act(state, 'auto');
    assert.deepEqual(act(resumed, 'auto'), live);
    state = resumed;
  }
  assert.equal(state.done, true);
  assert.ok(['player','draw'].includes(state.winner));
  assert.equal(state.turn, null);
  assert.throws(() => act(state, 'auto'), {status:409});
  const audit = roundAudit(state);
  assert.equal(audit.length + roundView(state).remaining, 52);
  assert.deepEqual(audit.map(c => c.index), audit.map((c,i) => i));
  assert.deepEqual(audit.slice(0,6).map(c => c.owner), ['player','bot','player','bot','player','bot']);
  for (const observed of [...starting.observed, ...roundView(state).observed]) {
    assert.equal(audit[observed.index].rank, observed.rank);
    assert.equal(audit[observed.index].suit, observed.suit);
  }
});

test('a sealed player cannot exchange, and a duplicate deck or unknown loadout cannot start', () => {
  const state = makeGame(['10♠','2♦','5♠','3♦','8♠','4♦']);
  act(state,'play',0);
  const sealed = act(state,'auto');
  assert.equal(sealed.player.sealed, true);
  assert.equal(sealed.turn, 'bot');
  act(state,'auto');
  const old = roundView(state);
  assert.throws(() => act(state,'swap',0), {status:409});
  assert.deepEqual(roundView(state), old);
  assert.throws(() => createRoundGame(Array(52).fill(ordered[0])), {status:400});
  assert.throws(() => createRoundGame(ordered, {botAbility:'constructor'}), {status:400});
  assert.throws(() => createRoundGame(ordered.slice(1)), {status:400});
});
