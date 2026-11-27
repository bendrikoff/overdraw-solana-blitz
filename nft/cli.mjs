import { createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { COLLECTION } from '../collection.js';
import { collectionAddress, create, createCollection, fetchAsset, fetchCollection, mplCore } from '@metaplex-foundation/mpl-core';
import { createSignerFromKeypair, publicKey, signerIdentity } from '@metaplex-foundation/umi';
import { base58 } from '@metaplex-foundation/umi/serializers';
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { LEGACY_SCHEMA, VRF_SCHEMA, checkMetadata, sha256 } from './instances.mjs';
import { publicUrl } from './urls.mjs';

const DEVNET = 'https://api.devnet.solana.com';
const usage = [
  'node cli.mjs list-skins',
  'node cli.mjs create-collection <metadata-url>',
  'node cli.mjs mint-instance <skin-id> <collection> <recipient> <metadata-url> <instance-id>',
  'node cli.mjs verify-instance <asset> <collection> <current-owner> <instance-id>'
].join('\n');

async function getPublic(uri) {
  publicUrl(uri, 'URI');
  const response = await fetch(uri, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new Error(`The server returned HTTP ${response.status} for ${uri}`);
  publicUrl(response.url, 'response URI');
  return response;
}

async function checkedArt(uri, skinId, id) {
  const document = await (await getPublic(uri)).json();
  const { card, backUrl, frontUrl } = await checkMetadata(document, skinId, id);
  await Promise.all([[backUrl, card.fields.back_sha256], [frontUrl, card.fields.front_sha256]].map(
    async ([url, expected]) => {
      const bytes = new Uint8Array(await (await getPublic(url)).arrayBuffer());
      if (sha256(bytes) !== expected) throw new Error(`The published SVG does not match the instance renderer: ${url}`);
    }
  ));
  return card;
}

function receiptAttributes(card, collection, recipient, uri) {
  const f = card.fields;
  const data = {
    skin_id: f.skin_id, seed: f.seed, slot: String(f.slot), renderer_version: String(f.renderer_version),
    source: f.source, issued_to: recipient,
    receipt_sha256: sha256(JSON.stringify([f, collection, recipient, uri]))
  };
  if (f.schema !== LEGACY_SCHEMA) Object.assign(data, { rank: f.rank, suit: f.suit, card_key: f.card_key });
  if (f.schema === VRF_SCHEMA) {
    if (recipient !== f.opening_wallet) throw new Error('The initial recipient must match the owner of the verified pack opening.');
    Object.assign(data, { opening: f.opening_account, opening_program: f.opening_program });
  }
  return Object.entries(data).map(([key, value]) => ({ key, value }));
}

function verifyReceipt(asset, collection, expected, uri, currentOwner) {
  if (asset.uri !== uri || collectionAddress(asset) !== collection ||
      (currentOwner && asset.owner !== currentOwner)) {
    throw new Error('The collection address, URI or current owner does not match the expected value.');
  }
  const actual = new Map((asset.attributes?.attributeList ?? []).map(a => [a.key, a.value]));
  if (expected.some(({ key, value }) => actual.get(key) !== value)) {
    throw new Error('The Metaplex Core record does not match the issued metadata.');
  }
}

async function readPayer() {
  const file = process.env.OVERDRAW_DEVNET_KEYPAIR;
  if (!file) throw new Error('Set OVERDRAW_DEVNET_KEYPAIR to the path of the keypair JSON file.');
  try {
    const numbers = JSON.parse(await readFile(file, 'utf8'));
    if (!Array.isArray(numbers) || numbers.length !== 64 ||
        !numbers.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) throw new Error();
    return Uint8Array.from(numbers);
  } catch {
    throw new Error('Could not read a Solana keypair from OVERDRAW_DEVNET_KEYPAIR (64-byte JSON array).');
  }
}

function issuanceSigner(umi, secret, scope) {
  // The same issuance safely reuses its address after an interrupted confirmation.
  const seed = createHmac('sha256', secret.subarray(0, 32))
    .update(JSON.stringify(['overdraw-core-devnet-v1', ...scope]))
    .digest();
  return createSignerFromKeypair(umi, umi.eddsa.createKeypairFromSeed(seed));
}

async function run([command, ...args]) {
  if (command === 'list-skins' && args.length === 0) {
    console.table(COLLECTION.map(({ id, name, rarity, finish }) => ({ id, name, rarity, finish })));
    return;
  }
  const umi = createUmi(DEVNET, { commitment: 'confirmed' }).use(mplCore());
  if (command === 'verify-instance' && args.length === 4) {
    const [assetId, collection, owner] = args.slice(0, 3).map(key => publicKey(key));
    const asset = await fetchAsset(umi, assetId);
    if (collectionAddress(asset) !== collection || asset.owner !== owner) {
      throw new Error('The NFT does not belong to the specified collection and current owner.');
    }
    const traits = new Map((asset.attributes?.attributeList ?? []).map(a => [a.key, a.value]));
    const card = await checkedArt(asset.uri, traits.get('skin_id'), args[3]);
    if (!traits.has('issued_to')) throw new Error('The NFT is missing its initial recipient.');
    verifyReceipt(asset, collection, receiptAttributes(card, collection, traits.get('issued_to'), asset.uri), asset.uri, owner);
    console.log(`Devnet: verified NFT ${assetId}, both images and current owner ${owner}.`);
    return;
  }
  const isCollection = command === 'create-collection' && args.length === 1;
  const isCard = ['mint-instance', 'mint-skin'].includes(command) && args.length === 5;
  if (!isCollection && !isCard) throw new Error(usage);
  const collection = isCard ? publicKey(args[1]) : null;
  const recipient = isCard ? publicKey(args[2]) : null;
  const uri = publicUrl(isCollection ? args[0] : args[3], 'metadata');
  const id = args[4];
  const card = isCard ? await checkedArt(uri, args[0], id) : null;
  const attributes = isCard ? receiptAttributes(card, collection, recipient, uri) : null;
  const secret = await readPayer();
  umi.use(signerIdentity(createSignerFromKeypair(umi, umi.eddsa.createKeypairFromSecretKey(secret))));
  const signer = issuanceSigner(umi, secret, isCollection ? ['collection'] : ['instance', collection, id]);
  const address = signer.publicKey;
  console.log(`Address: ${address}\nhttps://explorer.solana.com/address/${address}?cluster=devnet`);
  if (await umi.rpc.accountExists(address, { commitment: 'confirmed' })) {
    if (isCard) {
      const asset = await fetchAsset(umi, address);
      verifyReceipt(asset, collection, attributes, uri);
      console.log(`This instance has already been minted. Current owner: ${asset.owner}`);
    } else {
      const existing = await fetchCollection(umi, address);
      if (existing.uri !== uri) throw new Error('The existing collection has a different URI.');
      console.log('The collection already exists.');
    }
    return;
  }

  if (isCard && card.fields.schema === LEGACY_SCHEMA) {
    throw new Error('New mints require an export with a complete card front (version 2 or 3).');
  }
  let transaction;
  if (isCollection) {
    const doc = await (await getPublic(uri)).json();
    publicUrl(doc.image, 'image');
    if (typeof doc.name !== 'string' || !doc.name.trim()) throw new Error('The collection needs a name.');
    transaction = createCollection(umi, { collection: signer, name: doc.name.trim(), uri });
  } else {
    const group = await fetchCollection(umi, collection);
    transaction = create(umi, {
      asset: signer, collection: group, owner: recipient, name: card.name, uri,
      plugins: [{ type: 'Attributes', attributeList: attributes }]
    });
  }
  const { signature, result } = await transaction.sendAndConfirm(umi, { confirm: { commitment: 'confirmed' } });
  const txLink = `https://explorer.solana.com/tx/${base58.deserialize(signature)[0]}?cluster=devnet`;
  if (result.value.err) throw new Error(`The network rejected the transaction. ${txLink}`);
  console.log(`Confirmed on Devnet: ${txLink}`);
  if (isCard) verifyReceipt(await fetchAsset(umi, address), collection, attributes, uri, recipient);
}

run(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
