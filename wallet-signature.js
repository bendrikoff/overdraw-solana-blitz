import {createPublicKey,verify} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';

const keyPrefix = Buffer.from('302a300506032b6570032100','hex');
export const isWalletAddress = value => typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value);
export function validSignature(wallet, signature, message) {
  if (!isWalletAddress(wallet) || typeof signature !== 'string' || !/^[0-9a-f]{128}$/.test(signature)) return false;
  try {
    const pub = new PublicKey(wallet);
    if (pub.toBase58() !== wallet || !PublicKey.isOnCurve(pub.toBytes())) return false;
    const key = createPublicKey({format:'der', type:'spki', key:Buffer.concat([keyPrefix, pub.toBuffer()])});
    return verify(null, Buffer.from(message), key, Buffer.from(signature, 'hex'));
  } catch { return false; }
}
