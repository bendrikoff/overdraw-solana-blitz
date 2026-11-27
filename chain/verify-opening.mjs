import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {explorerUrl, readVerifiedOpening} from '../blitz-client.js';
import {verifyRoundTranscript} from '../blitz-shuffle.js';
import {COLLECTION, PACK_ALGORITHM, derivePackInstances} from '../collection.js';

// Validate the receipt from Solana before using any player-supplied transcript or derived artwork.
export async function openingReport(opening, transcript, readOpening = readVerifiedOpening) {
  const receipt = await readOpening(opening, {}, {evidence: true});
  const links = {opening: explorerUrl(receipt.opening), program: explorerUrl(receipt.programId)};
  if (receipt.requestSignature) links.request = explorerUrl(receipt.requestSignature, 'tx');
  if (receipt.fulfillSignature) links.fulfillment = explorerUrl(receipt.fulfillSignature, 'tx');
  const report = {verified: true, receipt, explorer: links};
  if (receipt.kind === 2) {
    report.type = 'round';
    if (transcript === undefined) return report;
    const matches = transcript?.cluster === 'devnet' && transcript.kind === 2 &&
      transcript.algorithm === 'overdraw-round-v1' && transcript.id === receipt.nonce &&
      ['opening', 'programId', 'wallet', 'nonce', 'commitment', 'seed'].every(key => transcript[key] === receipt[key]);
    if (!matches || !verifyRoundTranscript(transcript)) throw new Error('The transcript does not match this finalized opening and shuffle.');
    report.transcript = {verified: true, algorithm: transcript.algorithm, round: transcript.id, draws: transcript.draws.length};
    return report;
  }
  if (transcript !== undefined) throw new Error('A round transcript can only be used with a round opening (kind 2).');
  if (receipt.kind !== 0 && receipt.kind !== 1) throw new Error('Unknown opening kind.');
  const pack = receipt.kind === 0 ? 'classic' : 'atelier';
  const cards = await derivePackInstances(receipt.seed, pack);
  const names = new Map(COLLECTION.map(skin => [skin.id, skin.name]));
  report.type = 'pack';
  report.pack = pack;
  report.algorithm = PACK_ALGORITHM;
  report.cards = cards.map(card => ({
    slot: card.slot, rank: card.rank, suit: card.suit, skin: card.skinId, skinName: names.get(card.skinId),
    instance: card.id, seed: card.seed
  }));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [opening, transcriptPath, ...extra] = process.argv.slice(2);
  try {
    if (!opening || extra.length) throw new Error('Usage: npm run proof:devnet -- <opening-PDA> [roundTranscript.json]');
    const transcript = transcriptPath ? JSON.parse(await readFile(transcriptPath, 'utf8')) : undefined;
    const report = await openingReport(opening, transcript);
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error('Verification failed: ' + error.message);
    process.exitCode = 1;
  }
}
