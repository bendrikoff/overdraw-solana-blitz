import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { PACK_ALGORITHM } from '../collection.js';
import { PATTERN_VERSION, renderPatternSvg } from '../pattern-art.js';
import { metadataFor, renderPack, renderVerifiedPack } from './instances.mjs';
import { publicUrl } from './urls.mjs';

async function existsWithContent(file, content) {
  let current;
  try {
    current = await readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (current !== content) throw new Error(`A file already exists with different contents: ${file}`);
  return true;
}

async function main([publicDirectory, outputDirectory, ...args]) {
  const verified = args[0] === '--devnet';
  if (!publicDirectory || !outputDirectory || args.length !== (verified ? 3 : 2)) {
    throw new Error('npm run metadata -- <HTTPS-directory> <output-directory> <pack-id> <opening-seed>\n' +
      'npm run metadata -- <HTTPS-directory> <output-directory> --devnet <opening-address> <wallet>');
  }
  const base = new URL(publicUrl(publicDirectory, 'publication directory'));
  const cards = verified ? await renderVerifiedPack(args[1], args[2]) : await renderPack(args[1], args[0]);
  const { schema, pack_id: packId, opening_seed: openingSeed, opening_account: opening } = cards[0].fields;
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  function published(path) {
    const result = new URL(path, base);
    result.search = base.search;
    return result.href;
  }
  const prefix = `${schema}/${PACK_ALGORITHM}/art-v${PATTERN_VERSION}/${packId}/${opening || openingSeed}`;
  const coverPath = `collection-v${PATTERN_VERSION}.svg`;
  const coverUri = published(coverPath);
  const files = new Map([
    [coverPath, renderPatternSvg({ skinId: 'classic', seed: '0'.repeat(64), version: PATTERN_VERSION, slot: 0 }, 'back')],
    ['collection.json', JSON.stringify({
      name: 'Overdraw · Collectible Cards', image: coverUri,
      properties: { category: 'image', files: [{ uri: coverUri, type: 'image/svg+xml' }] }
    }, null, 2) + '\n']
  ]);
  const receipts = [];
  for (const card of cards) {
    const path = `${prefix}/slot-${card.fields.slot}`;
    files.set(path + '-back.svg', card.back);
    files.set(path + '-front.svg', card.front);
    const metadata = metadataFor(card, published(path + '-back.svg'), published(path + '-front.svg'));
    files.set(path + '.json', JSON.stringify(metadata, null, 2) + '\n');
    receipts.push({ slot: card.fields.slot, card: card.fields.card_key, skin: card.fields.skin_id,
      id: card.fields.instance_id, metadata: published(path + '.json') });
  }

  const output = resolve(outputDirectory);
  const pending = [];
  for (const [path, content] of files) {
    const file = join(output, path);
    if (!await existsWithContent(file, content)) pending.push({ file, content });
  }
  let created = 0;
  for (const { file, content } of pending) {
    await mkdir(dirname(file), { recursive: true });
    try {
      await writeFile(file, content, { flag: 'wx' });
      created++;
    } catch (error) {
      if (error.code !== 'EEXIST' || !await existsWithContent(file, content)) throw error;
    }
  }
  console.log(`${output} — files ready: ${files.size}, new: ${created}.`);
  console.log('Collection:', published('collection.json'));
  for (const receipt of receipts) console.log(JSON.stringify(receipt));
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
