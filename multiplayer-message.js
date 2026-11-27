import {formatSol} from './wager.js';

export function walletMessage(matchId, challenge, wallet) {
  return ['Overdraw | Solana Devnet', 'Link my wallet to this multiplayer duel.',
    'Wallet: ' + wallet, 'Duel: ' + matchId, 'Seat challenge: ' + challenge].join('\n');
}

export function collectionMessage(host, wallet, nonce) {
  return [host + ' requests access to your Overdraw card collection.', 'Sign in to sync cards and deck styles.',
    'Network: Solana Devnet', 'Wallet: ' + wallet, 'Challenge: ' + nonce].join('\n');
}

export const roomAlphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function roomCode(value) {
  if (typeof value !== 'string') return '';
  const code = value.trim().toUpperCase();
  return code.length === 6 && [...code].every(letter => roomAlphabet.includes(letter)) ? code : '';
}

export function roomMessage(host, wallet, nonce, amount, ability, mode, code, avatar) {
  const action = mode === 'create' ? 'Create a public duel room.' : 'Join duel room ' + code + '.';
  return [host + ' | Overdraw rooms | Solana Devnet', action,
    'Stake per player: ' + formatSol(amount) + ' SOL. Funding requires a separate transaction.',
    'Ability: ' + ability, ...(avatar === undefined ? [] : ['Avatar: ' + avatar]),
    'Wallet: ' + wallet, 'Room challenge: ' + nonce].join('\n');
}
