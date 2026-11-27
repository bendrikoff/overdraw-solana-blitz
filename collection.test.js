import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, webcrypto} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {sha256, toHex} from './procedural-seed.js';
import {
  COLLECTION, PACKS, COLLECTION_STORAGE_KEY, derivePackInstances, initializeCollection,
  readCollection, equipInstance, equipSkin, cardKey, deriveCardIdentity, equippedCardFor,
  CARD_RANKS, CARD_SUITS, clearEquippedCard, packKind, importVrfPack
} from './collection.js';

function importTestOpening(pack = 'classic', seed = toHex(webcrypto.getRandomValues(new Uint8Array(32)))) {
  return importVrfPack(pack, {
    cluster: 'devnet', wallet: '2'.repeat(43), programId: '3'.repeat(43),
    opening: new PublicKey(sha256(pack + seed)).toBase58(), kind: packKind(pack),
    nonce: '21'.repeat(32), commitment: '00'.repeat(32), seed
  });
}

function storageFor(t, entries = []) {
  const values = new Map(entries);
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); }
  };
  // These tests share an in-memory storage area, independent of host or worker Web Locks.
  for (const [name, value] of [['localStorage', storage], ['crypto', webcrypto], ['navigator', {}]]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {configurable: true, value});
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else delete globalThis[name];
    });
  }
  return {values, storage};
}

test('cosmetic SHA-256 matches Node crypto for UTF-8, empty and multiblock input', () => {
  for (const value of ['', 'abc', 'Проверка узора', 'x'.repeat(200)]) {
    assert.equal(toHex(sha256(value)), createHash('sha256').update(value).digest('hex'));
  }
});

test('opening bytes reproduce a versioned three-slot pack and distinct individual seeds', async () => {
  const bytes = new Uint8Array(32);
  const cards = await derivePackInstances(bytes, 'classic');
  assert.deepEqual(await derivePackInstances('00'.repeat(32), 'classic'), cards);
  assert.deepEqual(cards.map(c => c.skinId), ['aurora', 'classic', 'ember']);
  assert.deepEqual(cards.map(c => c.seed), [
    '4c6f8c91b3445095acc7f2f336e96788905ea38194fea835294808835d793558',
    'b92878037684b10aec2c6ea3bfbaddebb216127bc127d8ac3216f4cadbb63111',
    '0122d2a14da3dc76e1bfad57a12148cde8ac10cac65782e091fa4c8053db5e4e'
  ]);
  for (const [slot, card] of cards.entries()) {
    assert.equal(card.id, 'od1-' + card.seed);
    assert.equal(card.slot, slot);
    assert.equal(card.version, 1);
    assert.equal(card.source, 'pack');
    assert.equal(card.openingSeed, '00'.repeat(32));
    assert.equal(card.packId, 'classic');
  }
  const changed = bytes.slice();
  changed[31] = 1;
  assert.notDeepEqual((await derivePackInstances(changed,'classic')).map(c => c.id), cards.map(c => c.id));
  assert.notDeepEqual((await derivePackInstances(bytes,'atelier')).map(c => c.id), cards.map(c => c.id));
  await assert.rejects(derivePackInstances(new Uint8Array(4),'classic'));
  await assert.rejects(derivePackInstances('zz'.repeat(32),'classic'));
  await assert.rejects(derivePackInstances(bytes,'unknown'));
});

test('Atelier always contains a rare or better design and both covers exist in its catalog', async () => {
  assert.deepEqual(PACKS.map(pack => pack.cover), ['assets/collection/night-pack.png','assets/collection/atelier-pack.png']);
  const rarities = new Map(COLLECTION.map(card => [card.id,card.rarity]));
  for (let i = 0; i < 30; i++) {
    const cards = await derivePackInstances(new Uint8Array(32).fill(i), 'atelier');
    assert.equal(new Set(cards.map(card => card.seed)).size, 3);
    assert.ok(cards.some(card => ['rare','epic','legendary'].includes(rarities.get(card.skinId))));
  }
});

test('finalized pack bytes reproduce exactly three cards, and a recovered receipt is idempotent', async t => {
  storageFor(t);
  await initializeCollection();
  const proof = {
    cluster: 'devnet', wallet: '2'.repeat(43), programId: '3'.repeat(43), opening: '4'.repeat(43),
    nonce: '21'.repeat(32), kind: packKind('atelier'), commitment: '00'.repeat(32), seed: 'a1'.repeat(32),
    requestSignature: '5'.repeat(87), fulfillSignature: '6'.repeat(87)
  };
  const expected = await derivePackInstances(proof.seed, 'atelier');
  const first = await importVrfPack('atelier', proof);
  assert.deepEqual(first.instances.map(({vrf, ...card}) => card), expected);
  assert.deepEqual(first.instances.map(c => c.vrf), Array(3).fill(proof));
  const firstCard = first.instances[0];
  await clearEquippedCard(firstCard.rank, firstCard.suit);
  const restored = await importVrfPack('atelier', {...proof, fulfillSignature: undefined});
  assert.equal(restored.state.instances.length, 4);
  assert.deepEqual(restored.state.equippedByCard[firstCard.cardKey], null);
  assert.equal(readCollection().instances[1].vrf.fulfillSignature, proof.fulfillSignature);
  assert.equal(readCollection().instances[0].vrf, undefined);
  assert.deepEqual(restored.instances.map(c => c.id), expected.map(c => c.id));

  const before = readCollection();
  await assert.rejects(importVrfPack('classic', proof));
  await assert.rejects(importVrfPack('atelier', {...proof, kind: 2}));
  await assert.rejects(importVrfPack('atelier', {...proof, cluster: 'mainnet-beta'}));
  await assert.rejects(importVrfPack('atelier', {...proof, wallet: 'not a key'}));
  await assert.rejects(importVrfPack('atelier', {...proof, wallet: '7'.repeat(43)}));
  await assert.rejects(importVrfPack('atelier', {...proof, commitment: '22'.repeat(32)}));
  await assert.rejects(importVrfPack('atelier', {...proof, seed: 'b2'.repeat(32)}));
  await assert.rejects(importVrfPack('atelier', {...proof, opening: '8'.repeat(43)}));
  assert.deepEqual(readCollection(), before);
});

test('legacy counts and family selection migrate into stable individual records', async t => {
  const original = JSON.stringify({counts: {classic: 2, aurora: 3, ember: 1}, equipped: 'aurora'});
  const {values} = storageFor(t, [['overdraw-collection-v1',original]]);
  const before = readCollection();
  const state = await initializeCollection();
  assert.deepEqual(state, before);
  assert.deepEqual(state.counts, {classic: 2, aurora: 3, sunburst: 0, obsidian: 0, tide: 0, ember: 1});
  assert.equal(state.equipped, 'aurora');
  assert.equal(state.instances[0].source, 'starter');
  assert.equal(state.instances.filter(c => c.source === 'legacy').length, 5);
  assert.equal(new Set(state.instances.map(c => c.id)).size, 6);
  assert.equal(values.get('overdraw-collection-v1'), original);
  assert.deepEqual(readCollection(), state);
  const second = state.instances.filter(c => c.skinId === 'aurora')[1];
  assert.equal((await equipInstance(second.id)).equippedId, second.id);
  assert.equal(readCollection().equippedId, second.id);
});

test('starter is per installation; concurrent Devnet imports and failed saves preserve the collection', async t => {
  const {values,storage} = storageFor(t);
  const starter = await initializeCollection();
  const [,other] = await Promise.all([importTestOpening('classic'),importTestOpening('atelier')]);
  const state = readCollection();
  assert.equal(state.instances.length, 7);
  assert.equal(new Set(state.instances.map(c => c.id)).size, 7);
  assert.deepEqual(other.draws, other.instances.map(c => c.skinId));
  assert.deepEqual(other.instances.map(({vrf, ...card}) => card), await derivePackInstances(other.instances[0].openingSeed,'atelier'));
  await assert.rejects(equipInstance('nonexistent'));
  await assert.rejects(equipSkin('__proto__'));
  const saved = values.get(COLLECTION_STORAGE_KEY);
  const setItem = storage.setItem;
  storage.setItem = () => { throw new Error('quota'); };
  await assert.rejects(importTestOpening(), /could not be saved/);
  assert.equal(values.get(COLLECTION_STORAGE_KEY),saved);
  storage.setItem = setItem;
  values.clear();
  const fresh = await initializeCollection();
  assert.notEqual(fresh.equippedId, starter.equippedId);
});

test('a corrupt collection survives a failed Devnet import', async t => {
  const original = '{"version":9}';
  const {values} = storageFor(t, [[COLLECTION_STORAGE_KEY, original]]);
  assert.equal(readCollection().instances[0].skinId,'classic');
  await assert.rejects(importTestOpening());
  assert.equal(values.get(COLLECTION_STORAGE_KEY),original);
});

test('card identity is derived separately from the historical artwork and its slot', async () => {
  const oldSeeds = [
    '4c6f8c91b3445095acc7f2f336e96788905ea38194fea835294808835d793558',
    'b92878037684b10aec2c6ea3bfbaddebb216127bc127d8ac3216f4cadbb63111',
    '0122d2a14da3dc76e1bfad57a12148cde8ac10cac65782e091fa4c8053db5e4e'
  ];
  const cards = await derivePackInstances(new Uint8Array(32),'classic');
  assert.deepEqual(cards.map(card => card.seed), oldSeeds);
  assert.deepEqual(cards.map(card => card.cardKey), ['10♣','6♦','4♠']);
  assert.deepEqual(deriveCardIdentity(oldSeeds[0]), {rank: '10', suit: '♣', cardKey: '10♣'});
  assert.equal(cardKey(10,'♣'), '10♣');
  assert.equal(cardKey('Q','♥'), 'Q♥');
  assert.equal(cardKey('1','♣'), null);
  assert.equal(cardKey('2','clubs'), null);
  const possibilities = new Set();
  for (let i = 0; i < 1024; i++) possibilities.add(deriveCardIdentity(i.toString(16).padStart(64,'0')).cardKey);
  assert.equal(possibilities.size, 52);
});

test('v2 migrates only the old selection; packs fill empty faces and manual selection replaces one face', async t => {
  const starterSeed = '00'.repeat(32), priorSeed = '11'.padStart(64,'0');
  const starter = {id: 'od1-' + starterSeed, seed: starterSeed, skinId: 'classic', source: 'starter', slot: null, version: 1};
  const prior = {id: 'od1-' + priorSeed, seed: priorSeed, skinId: 'tide', source: 'legacy', slot: null, version: 1};
  const fromOldPack = await derivePackInstances('aa'.repeat(32),'atelier');
  const oldCards = fromOldPack.map(({rank,suit,cardKey,...record}) => record);
  const raw = JSON.stringify({version: 2, instances: [starter, prior, ...oldCards], equippedId: prior.id});
  const {values} = storageFor(t, [['overdraw-collection-v2',raw]]);
  const state = await initializeCollection();
  assert.equal(state.version, 3);
  assert.equal(values.get('overdraw-collection-v2'), raw);
  assert.deepEqual(state.instances.map(c => c.seed), [starter.seed,prior.seed,...fromOldPack.map(c => c.seed)]);
  assert.equal(state.instances[0].cardKey, 'Q♦');
  assert.deepEqual(state.equippedByCard, {'10♣': prior.id});
  assert.equal(equippedCardFor(state, 10, '♣').id, prior.id);
  assert.equal(equippedCardFor(state, 'Q', '♦'), null);

  const opening = await importTestOpening('classic', '1b'.padStart(64,'0'));
  const [ten, king, secondKing] = opening.instances;
  assert.deepEqual(opening.instances.map(c => c.cardKey), ['10♣','K♥','K♥']);
  assert.notEqual(king.id, secondKing.id);
  assert.equal(opening.state.equippedId, prior.id);
  assert.deepEqual(opening.state.equippedByCard, {'10♣': prior.id, 'K♥': king.id});
  const switched = await equipInstance(secondKing.id);
  assert.deepEqual(switched.equippedByCard, {'10♣': prior.id, 'K♥': secondKing.id});
  assert.equal(switched.equippedId, secondKing.id);
  await equipInstance(ten.id);
  assert.deepEqual(readCollection().equippedByCard, {'10♣': ten.id, 'K♥': secondKing.id});
  assert.equal(equippedCardFor(readCollection(), 'K','♥').id,secondKing.id);

  const bad = JSON.parse(values.get(COLLECTION_STORAGE_KEY));
  bad.equippedByCard['Q♦'] = ten.id;
  bad.equippedByCard['2♣'] = 'missing';
  values.set(COLLECTION_STORAGE_KEY, JSON.stringify(bad));
  assert.deepEqual(readCollection().equippedByCard, {'10♣': ten.id, 'K♥': secondKing.id});
});

test('choosing a standard card survives reload and another pack containing that same face', async t => {
  const {values} = storageFor(t);
  await initializeCollection();
  assert.equal(CARD_RANKS.length,13);
  assert.equal(CARD_SUITS.length,4);
  assert.ok(Object.isFrozen(CARD_RANKS) && Object.isFrozen(CARD_SUITS));
  assert.equal(new Set(CARD_RANKS.flatMap(rank => CARD_SUITS.map(suit => cardKey(rank,suit)))).size,52);
  const first = await importTestOpening('classic', '00'.repeat(32));
  const ten = first.instances[0];
  assert.equal(ten.cardKey,'10♣');
  const selected = await equipInstance(ten.id);
  const cleared = await clearEquippedCard(10,'♣');
  assert.deepEqual(cleared.instances,selected.instances);
  assert.deepEqual(cleared.equippedByCard,{...selected.equippedByCard,'10♣':null});
  assert.deepEqual(readCollection().equippedByCard,cleared.equippedByCard);
  assert.equal(equippedCardFor(readCollection(),10,'♣'),null);

  const second = await importTestOpening('classic', '1b'.padStart(64,'0'));
  assert.equal(second.instances[0].cardKey,'10♣');
  assert.equal(second.state.equippedByCard['10♣'],null);
  assert.ok(second.state.instances.some(card => card.id === ten.id));
  assert.ok(second.state.instances.some(card => card.id === second.instances[0].id));
  const restored = await equipInstance(second.instances[0].id);
  assert.deepEqual(restored.equippedByCard,{...second.state.equippedByCard,'10♣':second.instances[0].id});
  assert.equal(equippedCardFor(readCollection(),10,'♣').id,second.instances[0].id);
  const saved = values.get(COLLECTION_STORAGE_KEY);
  await assert.rejects(clearEquippedCard('12','♣'),/rank/);
  assert.equal(values.get(COLLECTION_STORAGE_KEY),saved);
});

test('browser mutations use the same lock and release it after a failed selection', async t => {
  storageFor(t);
  let pending = Promise.resolve();
  const locks = [];
  navigator.locks = {
    request(key, callback) {
      locks.push(key);
      const result = pending.then(callback);
      pending = result.catch(() => {});
      return result;
    }
  };
  await initializeCollection();
  await assert.rejects(equipInstance('missing'));
  await Promise.all([importTestOpening(), importTestOpening('atelier')]);
  assert.deepEqual(locks, Array(4).fill(COLLECTION_STORAGE_KEY));
  assert.equal(readCollection().instances.length, 7);
});
