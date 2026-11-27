import {total, winner, botChoice} from './engine.js';
import {abilities, useAbility, chooseAbility} from './abilities.js';
import {cardKey} from './collection.js';

export const SWAPS_PER_DUEL = 2;

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

export function roundOptions(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) fail(400, 'Invalid duel settings.');
  const {playerAbility = 'eye', botAbility = 'seal', difficulty = 'normal'} = options;
  if (![playerAbility, botAbility].every(id => typeof id === 'string' && Object.hasOwn(abilities, id)) ||
      !['easy','normal','hard'].includes(difficulty)) fail(400, 'Unknown ability or duel difficulty.');
  if (options.mode === 'pvp') {
    const {firstWallet, secondWallet, matchId, number, amount} = options;
    const wallet = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
    if (![firstWallet, secondWallet].every(value => typeof value === 'string' && wallet.test(value)) ||
        firstWallet === secondWallet || typeof matchId !== 'string' || !/^[0-9a-f]{64}$/.test(matchId) ||
        (options.currency!==undefined && options.currency!=='devnet-sol') ||
        !Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(amount) || amount < (options.currency?1:10)) {
      fail(400, 'Invalid multiplayer deal settings.');
    }
    const settings = {mode:'pvp', playerAbility, botAbility, firstWallet, secondWallet, matchId, number, amount,
      ...(options.currency?{currency:options.currency}:{})};
    const {swapsAtStart} = options;
    if (swapsAtStart !== undefined) {
      if (!Array.isArray(swapsAtStart) || swapsAtStart.length !== 2 || !Array.from(swapsAtStart).every(
        count => Number.isInteger(count) && count >= 0 && count <= SWAPS_PER_DUEL && (number > 1 || count === SWAPS_PER_DUEL)
      )) fail(400, 'Invalid starting exchange allowance.');
      settings.swapsAtStart = [...swapsAtStart];
    }
    return settings;
  }
  return {playerAbility, botAbility, difficulty};
}

function newSide(ability, swaps) {
  return {hand: [], table: [], stopped: false, swaps, abilities: [ability],
    usedAbility: false, sealed: false, reveal: false};
}

function log(game, message) {
  game.log.unshift(message);
  if (game.log.length > 6) game.log.pop();
}

function draw(game, who) {
  const index = game.drawOwners.length;
  if (index === game.deck.length) return;
  game.drawOwners.push(who);
  game[who].hand.push(game.deck[index]);
  if (who === 'player' || game.player.reveal) game.visible[index] = true;
  if (game.peerVisible && (who === 'bot' || game.bot.reveal)) game.peerVisible[index] = true;
}

export function createRoundGame(deck, options = {}) {
  const {playerAbility, botAbility, difficulty, swapsAtStart = [SWAPS_PER_DUEL, SWAPS_PER_DUEL]} = roundOptions(options);
  if (!Array.isArray(deck) || deck.length !== 52) fail(400, 'A duel requires a full deck of 52 cards.');
  const identities = new Set();
  const cards = Array.from(deck, (card, index) => {
    const key = cardKey(card?.rank, card?.suit);
    if (!key || identities.has(key)) fail(400, 'The deck contains an invalid or duplicate card.');
    identities.add(key);
    return {index, rank: String(card.rank), suit: card.suit};
  });
  const game = {deck: cards, drawOwners: [], visible: Array(52).fill(false), difficulty,
    player: newSide(playerAbility, swapsAtStart[0]), bot: newSide(botAbility, swapsAtStart[1]), turn: 'player', revision: 0,
    done: false, winner: null, roundValue: 1, log: ['Cards dealt. Your turn.']};
  if (options.mode === 'pvp') {
    game.mode = 'pvp';
    game.peerVisible = Array(52).fill(false);
    game.log = ['Cards dealt.'];
  }
  for (let i = 0; i < 3; i++) {
    draw(game, 'player');
    draw(game, 'bot');
  }
  return game;
}

function botAction(game) {
  const ability = chooseAbility(game, 'bot');
  if (ability) return {action: 'ability', id: ability};
  const bot = game.bot;
  const choice = botChoice(bot.hand, bot.table, game.player.table, {
    stopped: game.player.stopped, difficulty: game.difficulty
  });
  const score = total(bot.table);
  if (choice.action === 'stand' && score < 18 && bot.swaps > 0 && !bot.sealed &&
      game.drawOwners.length < game.deck.length && (!game.player.stopped || score < total(game.player.table))) {
    const highest = bot.hand.reduce((best, card, i) => total([card]) > total([bot.hand[best]]) ? i : best, 0);
    return {action: 'swap', index: highest};
  }
  return choice;
}

function finish(game) {
  game.done = true;
  game.turn = null;
  game.winner = winner(game.player.table, game.bot.table);
  if (game.mode === 'pvp') return log(game, game.winner === 'draw' ? 'A draw.' : (game.winner === 'player' ? 'Player 1' : 'Player 2') + ' wins the round.');
  log(game, {player:'You take the round!', bot:'The bot takes the round.', draw:'A draw.'}[game.winner]);
}

function takeTurn(game, who, {action, index, id}) {
  const side = game[who];
  const other = who === 'player' ? 'bot' : 'player';
  const name = game.mode === 'pvp' ? (who === 'player' ? 'Player 1' : 'Player 2') : (who === 'player' ? 'You' : 'Bot');
  if (action === 'ability') {
    const ability = id ?? side.abilities[0];
    if (!useAbility(game, who, ability)) fail(409, 'This ability is currently unavailable.');
    if (ability === 'eye' && (who === 'player' || game.peerVisible)) {
      const visible = who === 'player' ? game.visible : game.peerVisible;
      for (const card of game[other].hand) visible[card.index] = true;
    }
    log(game, name + ' · ' + abilities[ability].name);
    return;
  }
  if (action === 'stand') {
    side.stopped = true;
    log(game, (name + ' stood') + ' at ' + total(side.table) + '.');
  } else {
    if (action !== 'play' && action !== 'swap') fail(400, 'Unknown card action.');
    if (!Number.isInteger(index) || index < 0 || index >= side.hand.length) fail(400, 'Select a card from your current hand.');
    if (action === 'swap' && (side.sealed || !side.swaps || game.drawOwners.length === game.deck.length)) {
      fail(409, 'Swapping is currently unavailable.');
    }
    const [card] = side.hand.splice(index, 1);
    draw(game, who);
    if (action === 'play') {
      side.table.push(card);
      game.visible[card.index] = true;
      if (game.peerVisible) game.peerVisible[card.index] = true;
      log(game, name + ' · ' + card.rank + card.suit + ' played. Total: ' + total(side.table) + '.');
    } else {
      side.swaps--;
      log(game, name + ' · card swapped.');
    }
  }
  const score = total(side.table);
  if (score > 21) return finish(game);
  if (score === 21 || !side.hand.length) side.stopped = true;
  if (game.player.stopped && game.bot.stopped) return finish(game);
  game.turn = game[other].stopped ? who : other;
  game[game.turn].usedAbility = false;
}

export function applyRoundAction(game, command) {
  if (!command || !Number.isSafeInteger(command.revision) || command.revision < 0) fail(400, 'A round state revision is required.');
  if (command.revision !== game.revision) fail(409, 'The round state has changed. Refresh the table.');
  const {who, action} = command;
  if (!['player','bot'].includes(who) || (game.mode === 'pvp' ? action === 'auto' : who === 'bot' && action !== 'auto')) fail(400, 'Invalid participant action.');
  if (game.done || game.turn !== who || game[who].stopped) fail(409, 'This action is currently unavailable.');
  takeTurn(game, who, who === 'bot' && game.mode !== 'pvp' ? botAction(game) : command);
  game.revision++;
  return roundView(game);
}

function publicSide(side, showHand) {
  return {
    hand: side.hand.map(card => showHand ? {...card} : null), table: side.table.map(card => ({...card})),
    stopped: side.stopped, swaps: side.swaps, abilities: [...side.abilities],
    usedAbility: side.usedAbility, sealed: side.sealed, reveal: side.reveal
  };
}

export function roundView(game, seat = 'player') {
  const other = seat === 'player' ? 'bot' : 'player';
  const relative = value => seat === 'player' || !['player','bot'].includes(value) ? value : value === seat ? 'player' : 'bot';
  const seen = seat === 'player' ? game.visible : game.peerVisible;
  return {
    revision: game.revision, verified: true, turn: relative(game.turn), done: game.done,
    winner: relative(game.winner), roundValue: game.roundValue, remaining: game.deck.length - game.drawOwners.length,
    player: publicSide(game[seat], true), bot: publicSide(game[other], game[seat].reveal),
    observed: game.deck.filter(card => seen[card.index]).map(card => ({...card})),
    log: [...game.log]
  };
}

export function roundAudit(game) {
  if (!game.done) fail(409, 'The full draw history will be available after the round ends.');
  return game.drawOwners.map((owner, index) => ({...game.deck[index], owner}));
}
