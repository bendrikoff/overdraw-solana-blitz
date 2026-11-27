import {sha256, toHex} from './procedural-seed.js';
import {createRoundGame, applyRoundAction, roundAudit, roundOptions} from './blitz-round-engine.js';

export const ROUND_ALGORITHM = 'overdraw-round-v1';
const ranks = ['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
const suits = ['♠','♥','♦','♣'];
const hex32 = /^[0-9a-f]{64}$/;

function digest(domain, ...fields) {
  return sha256([ROUND_ALGORITHM, domain, ...fields].join('\0'));
}

function requireHex(...fields) {
  if (!fields.every(value => typeof value === 'string' && hex32.test(value))) {
    throw new Error('Deal verification requires 32-byte hexadecimal values.');
  }
}

export function roundCommitment(id, secret, options, wallet) {
  requireHex(id, secret);
  if (options !== undefined) {
    const settings = roundOptions(options);
    const {playerAbility,botAbility,difficulty} = settings;
    if (settings.mode === 'pvp') {
      const {firstWallet,secondWallet,matchId,number,amount} = settings;
      if (wallet !== firstWallet) throw new Error('The first seat must sign this deal.');
      const terms = [id, secret, matchId, String(number), String(amount), firstWallet, playerAbility, secondWallet, botAbility];
      if (settings.swapsAtStart) terms.push('duel-swaps', ...settings.swapsAtStart.map(String));
      return toHex(digest(settings.currency?'commit-pvp-devnet-sol-v1':'commit-pvp-v1', ...terms));
    }
    if (typeof wallet !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) throw new Error('Invalid round wallet.');
    return toHex(digest('commit-duel-v1',id,secret,wallet,playerAbility,botAbility,difficulty));
  }
  return toHex(digest('commit', id, secret));
}

export function shuffleRound(id, secret, seed) {
  requireHex(id, secret, seed);
  const key = toHex(digest('shuffle', id, secret, seed));
  let block = new Uint8Array(0);
  let cursor = 0;
  let counter = 0;
  function nextWord() {
    if (cursor === block.length) {
      block = digest('stream', key, String(counter++));
      cursor = 0;
    }
    const word = new DataView(block.buffer, block.byteOffset + cursor, 4).getUint32(0, false);
    cursor += 4;
    return word;
  }
  const cards = suits.flatMap(suit => ranks.map(rank => ({rank, suit})));
  for (let i = cards.length - 1; i > 0; i--) {
    const bound = i + 1;
    const limit = 0x100000000 - (0x100000000 % bound);
    let word = nextWord();
    while (word >= limit) word = nextWord();
    const target = word % bound;
    [cards[i], cards[target]] = [cards[target], cards[i]];
  }
  return cards;
}

// This checks the published shuffle locally. The VRF seed and commitment also
// need to match the finalized Opening PDA read independently from devnet.
export function verifyRoundTranscript(proof, observedCards) {
  if (!proof || proof.algorithm !== ROUND_ALGORITHM || proof.id !== proof.nonce ||
      ![proof.id, proof.secret, proof.commitment, proof.seed].every(value => typeof value === 'string' && hex32.test(value)) ||
      !Array.isArray(proof.draws) || proof.draws.length > 52 ||
      (observedCards !== undefined && (!Array.isArray(observedCards) || observedCards.length > proof.draws.length))) return false;
  try {
    if (roundCommitment(proof.id,proof.secret,proof.duel?.options,proof.wallet) !== proof.commitment) return false;
  } catch { return false; }
  const deck = shuffleRound(proof.id, proof.secret, proof.seed);
  let audited;
  if (proof.duel !== undefined) {
    try {
      const duel = proof.duel;
      if (!duel || duel.algorithm !== (duel.options?.mode === 'pvp' ? 'overdraw-pvp-v1' : 'overdraw-duel-v1') || !duel.options || !Array.isArray(duel.actions) ||
          duel.actions.length > 200) return false;
      const game = createRoundGame(deck,duel.options);
      for (const action of duel.actions) applyRoundAction(game,action);
      if (!game.done || duel.winner !== game.winner || duel.roundValue !== game.roundValue) return false;
      audited = roundAudit(game);
      if (audited.length !== proof.draws.length) return false;
    } catch { return false; }
  }
  for (let i = 0; i < proof.draws.length; i++) {
    const shown = proof.draws[i];
    if (shown?.index !== i || shown.rank !== deck[i].rank || shown.suit !== deck[i].suit) return false;
    if (audited ? audited[i].owner !== shown.owner : shown.owner !== undefined) return false;
  }
  if (observedCards !== undefined) {
    const indexed = observedCards.every(card => Number.isSafeInteger(card?.index));
    if (!indexed && observedCards.length !== proof.draws.length) return false;
    const seen = new Set();
    for (let i = 0; i < observedCards.length; i++) {
      const observed = observedCards[i];
      const position = indexed ? observed.index : i;
      const actual = proof.draws[position];
      if (seen.has(position) || !actual || observed?.rank !== actual.rank || observed?.suit !== actual.suit ||
          (observed.owner !== undefined && observed.owner !== actual.owner)) return false;
      seen.add(position);
    }
  }
  return true;
}
