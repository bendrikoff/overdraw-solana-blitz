import {sha256, toHex} from './procedural-seed.js';

export const COLLECTION_STORAGE_KEY = 'overdraw-collection-v3';
export const PACK_ALGORITHM = 'overdraw-pack-v1';
export const CARD_IDENTITY_ALGORITHM = 'overdraw-card-v1';
const previousCollectionKey = 'overdraw-collection-v2';
const legacyKey = 'overdraw-collection-v1';
const installationKey = 'overdraw-design-installation-v1';
const seedPattern = /^[0-9a-f]{64}$/;
const previewSeed = '0'.repeat(64);

export const COLLECTION = Object.freeze([
  {id: 'classic', name: 'Classic', rarity: 'common', finish: 'plain', weight: 20},
  {id: 'aurora', name: 'Aurora', rarity: 'rare', finish: 'holo', weight: 15},
  {id: 'sunburst', name: 'Sunburst Gold', rarity: 'epic', finish: 'gold', weight: 9},
  {id: 'obsidian', name: 'Obsidian Prism', rarity: 'legendary', finish: 'prism', weight: 2},
  {id: 'tide', name: 'Pearl Tide', rarity: 'rare', finish: 'pearl', weight: 24},
  {id: 'ember', name: 'Ember', rarity: 'common', finish: 'foil', weight: 30}
].map(item => Object.freeze(item)));

export const PACK_TREASURY = 'A2jr38Fs227NDEwhs5hmtMNq8zpTbn69YcqEx5KF6UPm';
export const PACKS = Object.freeze([
  {id: 'classic', kind: 0, priceLamports: 10_000_000, name: 'Classic Pack', description: 'Three cards, each with its own pattern on the front and back.', cover: 'assets/collection/night-pack.png', count: 3, guaranteedRare: 0},
  {id: 'atelier', kind: 1, priceLamports: 25_000_000, name: 'Atelier', description: 'Three patterned cards, with at least one Rare or better.', cover: 'assets/collection/atelier-pack.png', count: 3, guaranteedRare: 1}
].map(pack => Object.freeze(pack)));

const skins = new Set(COLLECTION.map(item => item.id));
const rareSkins = COLLECTION.filter(item => ['rare', 'epic', 'legendary'].includes(item.rarity));

function checkedPack(id) {
  const pack = PACKS.find(item => item.id === id);
  if (!pack) throw new Error('Unknown pack type.');
  return pack;
}

function seedHex(value) {
  if (value instanceof Uint8Array && value.byteLength === 32) return toHex(value);
  if (typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase();
  throw new Error('A pack requires an opening seed of exactly 32 bytes.');
}

function randomSeed() {
  if (!globalThis.crypto?.getRandomValues) throw new Error('This browser does not provide a random byte generator.');
  return toHex(globalThis.crypto.getRandomValues(new Uint8Array(32)));
}

export const CARD_RANKS = Object.freeze(['A','2','3','4','5','6','7','8','9','10','J','Q','K']);
export const CARD_SUITS = Object.freeze(['♠','♥','♦','♣']);
export const SUIT_NAMES = Object.freeze({'♠': 'Spades', '♥': 'Hearts', '♦': 'Diamonds', '♣': 'Clubs'});
const rankNames = {A: 'Ace', 2: 'Two', 3: 'Three', 4: 'Four', 5: 'Five', 6: 'Six',
  7: 'Seven', 8: 'Eight', 9: 'Nine', 10: 'Ten', J: 'Jack', Q: 'Queen', K: 'King'};
const validCardKeys = new Set(CARD_RANKS.flatMap(rank => CARD_SUITS.map(suit => rank + suit)));

export function cardName(card, spoken = false) {
  return rankNames[card.rank] + (spoken ? ' of ' + SUIT_NAMES[card.suit] : ' ' + card.suit);
}

// Numeric ranks from the game and string ranks in collectible metadata use the same key.
export function cardKey(rank, suit) {
  const label = typeof rank === 'number' ? String(rank) : rank;
  return CARD_RANKS.includes(label) && CARD_SUITS.includes(suit) ? label + suit : null;
}

function identityIndex(seed, field, size) {
  const limit = 256 - 256 % size;
  for (let attempt = 0; ; attempt++) {
    const bytes = sha256([CARD_IDENTITY_ALGORITHM, seed, field, attempt].join('\0'));
    const byte = bytes.find(value => value < limit);
    if (byte !== undefined) return byte % size;
  }
}

export function deriveCardIdentity(input) {
  const seed = seedHex(input);
  const rank = CARD_RANKS[identityIndex(seed, 'rank', CARD_RANKS.length)];
  const suit = CARD_SUITS[identityIndex(seed, 'suit', CARD_SUITS.length)];
  return {rank, suit, cardKey: cardKey(rank, suit)};
}

// Rejection sampling avoids assigning the leftover byte range to the first families.
function weightedFamily(domain, pool) {
  const total = pool.reduce((sum, item) => sum + item.weight, 0);
  const limit = 256 - 256 % total;
  for (let attempt = 0; ; attempt++) {
    const bytes = sha256(domain + '\0family\0' + attempt);
    for (const byte of bytes) {
      if (byte >= limit) continue;
      let roll = byte % total;
      for (const {id, weight} of pool) {
        if (roll < weight) return id;
        roll -= weight;
      }
    }
  }
}

export function instance(skinId, seed, source, slot = null) {
  return {id: 'od1-' + seed, skinId, seed, slot, source, version: 1, ...deriveCardIdentity(seed)};
}

function derivePackSlot(openingSeed, pack, slot) {
  const domain = [PACK_ALGORITHM, pack.id, openingSeed, slot].join('\0');
  const artwork = sha256(domain + '\0art');
  // Reserve two bits for the slot. Even repeated families get three distinct seeds.
  artwork[31] = (artwork[31] & 0xfc) | slot;
  const pool = slot < pack.count - pack.guaranteedRare ? COLLECTION : rareSkins;
  return {...instance(weightedFamily(domain, pool), toHex(artwork), 'pack', slot), openingSeed, packId: pack.id};
}

export async function derivePackInstances(input, packId) {
  const openingSeed = seedHex(input);
  const pack = checkedPack(packId);
  return Array.from({length: pack.count}, (_, slot) => derivePackSlot(openingSeed, pack, slot));
}

export function packKind(packId) {
  return checkedPack(packId).kind;
}

// The caller authenticates this finalized account through the Devnet client.
// Only persist its public fields, never a URL or a transaction supplied by an input form.
export function packReceipt(packId, proof) {
  const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
  if (!proof || proof.cluster !== 'devnet' || proof.kind !== packKind(packId) ||
      ![proof.opening, proof.programId, proof.wallet].every(value => typeof value === 'string' && address.test(value)) ||
      !seedPattern.test(proof.nonce) || !seedPattern.test(proof.seed) || proof.commitment !== previewSeed) {
    throw new Error('The Devnet opening does not match the selected pack.');
  }
  const {cluster,opening,programId,wallet,kind,nonce,seed,commitment} = proof;
  const receipt = {cluster,opening,programId,wallet,kind,nonce,seed,commitment};
  if (proof.paidLamports !== undefined || proof.treasury !== undefined) {
    if (proof.paidLamports !== checkedPack(packId).priceLamports || proof.treasury !== PACK_TREASURY) {
      throw new Error('Invalid Devnet pack payment.');
    }
    receipt.paidLamports = proof.paidLamports;
    receipt.treasury = proof.treasury;
  }
  for (const field of ['requestSignature','fulfillSignature']) {
    if (proof[field] != null) {
      if (typeof proof[field] !== 'string' || !signature.test(proof[field])) {
        throw new Error('The opening contains an invalid transaction signature.');
      }
      receipt[field] = proof[field];
    }
  }
  return receipt;
}

export function snapshot(instances, requestedId, savedLoadout) {
  const counts = Object.fromEntries(COLLECTION.map(({id}) => [id, 0]));
  for (const card of instances) counts[card.skinId]++;
  const byId = new Map(instances.map(card => [card.id, card]));
  const selected = byId.get(requestedId) ?? instances[0];
  const equippedByCard = {};
  if (savedLoadout === undefined) {
    // v1/v2 stored just one equipped variant. It belongs to exactly one playable card.
    if (selected) equippedByCard[selected.cardKey] = selected.id;
  } else {
    for (const [key, id] of Object.entries(savedLoadout ?? {})) {
      // Null is an explicit choice of the standard face. Missing keys can auto-equip.
      if ((id === null && validCardKeys.has(key)) || byId.get(id)?.cardKey === key) equippedByCard[key] = id;
    }
  }
  return {version: 3, instances, counts, equipped: selected?.skinId ?? 'classic', equippedId: selected?.id ?? null, equippedByCard};
}

export function equippedCardFor(state, rank, suit) {
  const key = cardKey(rank, suit);
  const id = key && state.equippedByCard[key];
  return id ? state.instances.find(card => card.id === id && card.cardKey === key) ?? null : null;
}

function migratedState(raw, deviceSeed) {
  let old;
  try { old = raw ? JSON.parse(raw) : null; } catch { old = null; }
  const rows = [];
  for (const {id} of COLLECTION) {
    const saved = old?.counts?.[id];
    const minimum = id === 'classic' ? 1 : 0;
    const count = Number.isSafeInteger(saved) && saved > 0 ? saved : minimum;
    // A corrupt legacy integer must not exhaust the tab when expanded into full records.
    if (count > 100000 - rows.length) throw new Error('The legacy collection archive is too large. Your original data has been preserved.');
    for (let i = 0; i < count; i++) {
      const source = id === 'classic' && i === 0 ? 'starter' : 'legacy';
      const seed = toHex(sha256(['overdraw-migration-v1',deviceSeed,id,i].join('\0')));
      rows.push(instance(id, seed, source));
    }
  }
  return snapshot(rows, rows.find(card => card.skinId === old?.equipped)?.id);
}

function readKey(storage, key) {
  try { return storage.getItem(key); } catch {
    throw new Error('Could not read the collection. Enable local storage in your browser.');
  }
}

function writeKey(storage, key, value) {
  try { storage.setItem(key, value); } catch {
    throw new Error('The collection could not be saved. Check available space and storage permissions.');
  }
}

function deviceSeed(storage) {
  const existing = readKey(storage, installationKey);
  if (existing && seedPattern.test(existing)) return existing;
  writeKey(storage, installationKey, randomSeed());
  return readKey(storage, installationKey);
}

// Repeated reads verify identities from the seed without rehashing an unchanged collection.
let decodedIdentities = new Map();
function decode(raw) {
  let saved;
  try { saved = JSON.parse(raw); } catch {}
  if (![2,3].includes(saved?.version) || !Array.isArray(saved.instances) || !saved.instances.length) {
    throw new Error('Could not read the saved collection version. Your original data has been preserved.');
  }
  const seen = new Set();
  for (const card of saved.instances) {
    const knownSource = ['starter','legacy','pack'].includes(card?.source);
    const validOrigin = card?.source === 'pack'
      ? Number.isInteger(card.slot) && card.slot >= 0 && card.slot < 3 &&
        typeof card.openingSeed === 'string' && seedPattern.test(card.openingSeed) && PACKS.some(pack => pack.id === card.packId)
      : card?.slot === null;
    if (card?.version !== 1 || typeof card.seed !== 'string' || card.id !== 'od1-' + card.seed || !seedPattern.test(card.seed) ||
        !skins.has(card.skinId) || !knownSource || !validOrigin || seen.has(card.id)) {
      throw new Error('The saved collection contains a damaged card instance. Your original data has been preserved.');
    }
    if (card.vrf) {
      const proof = packReceipt(card.packId, card.vrf);
      const expected = derivePackSlot(proof.seed, checkedPack(card.packId), card.slot);
      if (card.source !== 'pack' || card.openingSeed !== proof.seed || card.id !== expected.id || card.skinId !== expected.skinId) {
        throw new Error('The collection pattern does not match the Devnet opening result.');
      }
      card.vrf = proof;
    }
    seen.add(card.id);
  }
  const nextIdentities = new Map();
  const instances = saved.instances.map(card => {
    const identity = decodedIdentities.get(card.seed) ?? deriveCardIdentity(card.seed);
    nextIdentities.set(card.seed, identity);
    return {...card, ...identity};
  });
  decodedIdentities = nextIdentities;
  return snapshot(instances, saved.equippedId, saved.version === 2 ? undefined : saved.equippedByCard ?? {});
}

function storageAccess() {
  try { if (globalThis.localStorage) return globalThis.localStorage; } catch {}
  throw new Error('Local collection storage is unavailable.');
}

function loadState(storage, raw = readKey(storage, COLLECTION_STORAGE_KEY)) {
  if (raw !== null) return decode(raw);
  const previous = readKey(storage, previousCollectionKey);
  if (previous !== null) return decode(previous);
  return migratedState(readKey(storage, legacyKey), deviceSeed(storage));
}

function saveState(storage, state) {
  const {version, instances, equippedId, equippedByCard} = state;
  writeKey(storage, COLLECTION_STORAGE_KEY, JSON.stringify({version, instances, equippedId, equippedByCard}));
}

export function existingLocalCollection() {
  const storage = storageAccess();
  if ([COLLECTION_STORAGE_KEY, previousCollectionKey, legacyKey].every(key => readKey(storage, key) === null)) return null;
  return loadState(storage);
}

export function previewCollection() {
  return snapshot([], null, {});
}

export function readCollection() {
  try { return loadState(storageAccess()); } catch {
    return migratedState(null, previewSeed);
  }
}

let localQueue = Promise.resolve();
function withLock(work) {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(COLLECTION_STORAGE_KEY, async () => work());
  // Browsers without Web Locks serialize this tab; the storage write itself is atomic.
  const result = localQueue.then(work);
  localQueue = result.catch(() => {});
  return result;
}

export async function initializeCollection() {
  try {
    return await withLock(() => {
      const storage = storageAccess();
      const raw = readKey(storage, COLLECTION_STORAGE_KEY);
      const state = loadState(storage, raw);
      if (raw === null) saveState(storage, state);
      return state;
    });
  } catch { return readCollection(); }
}

function mutate(update) {
  return withLock(() => {
    const storage = storageAccess();
    const result = update(loadState(storage));
    saveState(storage, result.state);
    return result;
  });
}

export async function importVrfPack(packId, verifiedOpening) {
  const receipt = packReceipt(packId, verifiedOpening);
  const cards = await derivePackInstances(receipt.seed, packId);
  const instances = cards.map(card => ({...card, vrf: receipt}));
  return mutate(current => {
    const known = new Map(current.instances.map(card => [card.id, card]));
    for (const previous of current.instances) {
      const prior = previous.vrf;
      if (!prior) continue;
      const sameOpening = prior.opening === receipt.opening;
      const sameResult = prior.seed === receipt.seed && prior.kind === receipt.kind;
      if (sameOpening !== sameResult || (sameOpening && ['wallet','programId','nonce','commitment'].some(key => prior[key] !== receipt[key]))) {
        throw new Error('The opening data does not match the saved cards.');
      }
    }
    const equippedByCard = {...current.equippedByCard};
    for (const card of instances) {
      if (!known.has(card.id) && !Object.hasOwn(equippedByCard, card.cardKey)) equippedByCard[card.cardKey] = card.id;
      const previous = known.get(card.id);
      if (previous?.vrf) card.vrf = {...previous.vrf, ...card.vrf};
      known.set(card.id, card);
    }
    const state = snapshot([...known.values()], current.equippedId, equippedByCard);
    return {state, draws: instances.map(card => card.skinId), instances};
  });
}

async function selectCard(find) {
  const {state} = await mutate(current => {
    const card = find(current);
    if (!card) throw new Error('This card back is not in your collection yet.');
    return {state: snapshot(current.instances, card.id, {...current.equippedByCard, [card.cardKey]: card.id})};
  });
  return state;
}

export function equipInstance(id) {
  return selectCard(state => state.instances.find(card => card.id === id));
}

export async function clearEquippedCard(rank, suit) {
  const key = cardKey(rank, suit);
  if (!key) throw new Error('Unknown card rank or suit.');
  const {state} = await mutate(current => ({
    state: snapshot(current.instances, current.equippedId, {...current.equippedByCard, [key]: null})
  }));
  return state;
}

export function equipSkin(skinId) {
  return selectCard(state => state.instances.find(card => card.skinId === skinId));
}
