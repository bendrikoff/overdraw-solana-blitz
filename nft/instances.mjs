import { createHash } from 'node:crypto';
import { COLLECTION, CARD_IDENTITY_ALGORITHM, PACK_ALGORITHM, deriveCardIdentity, derivePackInstances } from '../collection.js';
import { PATTERN_VERSION, renderPatternSvg } from '../pattern-art.js';
import { COLLECTIBLE_FACE_VERSION, FACE_FOIL_VERSION, renderCollectibleFaceSvg } from '../collectible-face.js';
import { publicUrl } from './urls.mjs';

export const LOCAL_SOURCE = 'local-unverified';
export const LEGACY_SCHEMA = 'overdraw-instance-v1';
export const SCHEMA = 'overdraw-instance-v2';
export const VRF_SOURCE = 'magicblock-vrf-devnet';
export const VRF_SCHEMA = 'overdraw-instance-v3';
const PACK_COMMITMENT = '00'.repeat(32);
// Already-published metadata must remain verifiable after localizing the catalog.
const historicalNames = {
  classic: 'Классика', aurora: 'Северное сияние', sunburst: 'Солнечное золото',
  obsidian: 'Обсидиановая призма', tide: 'Перламутровый прилив', ember: 'Тлеющий уголь'
};

export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

export async function renderPack(openingSeed, packId, schema = SCHEMA) {
  if (schema !== SCHEMA && schema !== LEGACY_SCHEMA) throw new Error('Unknown instance schema.');
  if (!/^[0-9a-f]{64}$/.test(openingSeed)) throw new Error('opening-seed must contain 64 lowercase hexadecimal characters.');
  const instances = await derivePackInstances(openingSeed, packId);
  return instances.map(instance => {
    const skin = COLLECTION.find(item => item.id === instance.skinId);
    if (!skin || instance.version !== PATTERN_VERSION) throw new Error('The instance version or pattern family is not supported.');
    const legacy = schema === LEGACY_SCHEMA;
    const back = renderPatternSvg(instance, 'back');
    const identity = deriveCardIdentity(instance.seed);
    if (!legacy && ['rank', 'suit', 'cardKey'].some(key => identity[key] !== instance[key])) {
      throw new Error('The opening rank or suit does not match the individual seed.');
    }
    const front = legacy ? renderPatternSvg(instance, 'front') : renderCollectibleFaceSvg(instance);
    // Keep v1 field order: its Core receipt includes a digest of the serialized record.
    const fields = {
      schema, source: LOCAL_SOURCE, pack_algorithm: PACK_ALGORITHM,
      pack_id: packId, opening_seed: openingSeed, slot: instance.slot,
      instance_id: instance.id, skin_id: skin.id, seed: instance.seed,
      renderer_version: instance.version, rarity: skin.rarity, finish: skin.finish,
      back_sha256: sha256(back), front_sha256: sha256(front)
    };
    if (!legacy) Object.assign(fields, {
      identity_algorithm: CARD_IDENTITY_ALGORITHM, rank: identity.rank, suit: identity.suit,
      card_key: identity.cardKey, face_version: COLLECTIBLE_FACE_VERSION, foil_version: FACE_FOIL_VERSION
    });
    const title = legacy ? skin.name : identity.cardKey + ' · ' + skin.name;
    return { fields, back, front, name: 'Overdraw · ' + title + ' · ' + instance.seed.slice(0, 8) };
  });
}

// Only a finalized account belonging to the configured Overdraw program may
// supply verified randomness. Never promote a client-provided seed or receipt.
export async function renderVerifiedPack(opening, wallet) {
  if (typeof opening !== 'string' || !opening || typeof wallet !== 'string' || !wallet) {
    throw new Error('Verification requires the opening address and the pack owner’s wallet.');
  }
  const { readVerifiedOpening } = await import('../blitz-client.js');
  const receipt = await readVerifiedOpening(opening, { wallet, commitment: PACK_COMMITMENT });
  const packId = ['classic', 'atelier'][receipt.kind];
  if (!Number.isInteger(receipt.kind) || !packId || receipt.wallet !== wallet ||
      receipt.opening !== opening || receipt.cluster !== 'devnet' || receipt.commitment !== PACK_COMMITMENT) {
    throw new Error('The receipt does not match a verified Overdraw pack opening on Devnet.');
  }
  const cards = await renderPack(receipt.seed, packId);
  for (const { fields } of cards) {
    Object.assign(fields, {
      schema: VRF_SCHEMA, source: VRF_SOURCE, cluster: receipt.cluster,
      opening_account: receipt.opening, opening_wallet: receipt.wallet,
      opening_program: receipt.programId, opening_nonce: receipt.nonce,
      opening_kind: receipt.kind, opening_commitment: receipt.commitment
    });
  }
  return cards;
}

export function metadataFor(card, backUri, frontUri) {
  const files = card.fields.schema === LEGACY_SCHEMA ? [backUri, frontUri] : [frontUri, backUri];
  return {
    name: card.name, image: files[0],
    attributes: Object.entries(card.fields).map(([trait_type, value]) => ({ trait_type, value })),
    properties: {
      category: 'image', files: files.map(uri => ({ uri, type: 'image/svg+xml' })),
      overdraw: { ...card.fields }
    }
  };
}

export async function checkMetadata(document, expectedSkin, expectedId) {
  const fields = document?.properties?.overdraw;
  const verified = fields?.schema === VRF_SCHEMA && fields.source === VRF_SOURCE;
  const local = fields?.source === LOCAL_SOURCE && [SCHEMA, LEGACY_SCHEMA].includes(fields.schema);
  if ((!verified && !local) ||
      !Number.isInteger(fields.slot) || fields.slot < 0 || fields.slot > 2) {
    throw new Error('Overdraw instance metadata with a valid source and slot 0, 1 or 2 is required.');
  }
  const cards = verified ? await renderVerifiedPack(fields.opening_account, fields.opening_wallet)
    : await renderPack(fields.opening_seed, fields.pack_id, fields.schema);
  const card = cards[fields.slot];
  if (card.fields.instance_id !== expectedId || card.fields.skin_id !== expectedSkin) {
    throw new Error('The pack slot does not match the provided instance-id and skin-id.');
  }
  const entries = Object.entries(card.fields);
  const traits = document.attributes;
  const historicalTitle = (fields.schema === LEGACY_SCHEMA ? '' : card.fields.card_key + ' · ') + historicalNames[card.fields.skin_id];
  const historicalName = 'Overdraw · ' + historicalTitle + ' · ' + card.fields.seed.slice(0, 8);
  if ((document.name !== card.name && document.name !== historicalName) || Object.keys(fields).length !== entries.length ||
      !Array.isArray(traits) || traits.length !== entries.length ||
      entries.some(([k, v]) => fields[k] !== v || !traits.some(t => t?.trait_type === k && t.value === v))) {
    throw new Error('The metadata does not match the reproducible Overdraw instance.');
  }
  const files = document.properties.files;
  if (!Array.isArray(files) || files.length !== 2 ||
      files.some(f => f?.type !== 'image/svg+xml') || files[0].uri !== document.image) {
    throw new Error('A primary SVG image and a second SVG are required.');
  }
  const [primary, secondary] = files.map(f => publicUrl(f.uri, 'properties.files'));
  card.name = document.name;
  return fields.schema === LEGACY_SCHEMA
    ? { card, backUrl: primary, frontUrl: secondary }
    : { card, backUrl: secondary, frontUrl: primary };
}
