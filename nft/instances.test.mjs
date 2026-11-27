import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkMetadata, LEGACY_SCHEMA, metadataFor, renderPack, SCHEMA} from './instances.mjs';

test('English NFT names and previously published names verify against the same immutable cards', async () => {
  const oldNames = {
    classic: 'Классика', aurora: 'Северное сияние', sunburst: 'Солнечное золото',
    obsidian: 'Обсидиановая призма', tide: 'Перламутровый прилив', ember: 'Тлеющий уголь'
  };
  const seed = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
  for (const schema of [LEGACY_SCHEMA, SCHEMA]) {
    for (const card of await renderPack(seed, 'atelier', schema)) {
      assert.doesNotMatch(card.name, /[А-Яа-яЁё]/);
      const document = metadataFor(card, 'https://example.com/back.svg', 'https://example.com/front.svg');
      const verify = value => checkMetadata(value, card.fields.skin_id, card.fields.instance_id);
      const english = await verify(document);
      assert.equal(english.card.name, document.name);

      const oldTitle = (schema === LEGACY_SCHEMA ? '' : card.fields.card_key + ' · ') + oldNames[card.fields.skin_id];
      const historical = {...document, name: 'Overdraw · ' + oldTitle + ' · ' + card.fields.seed.slice(0, 8)};
      const restored = await verify(historical);
      assert.equal(restored.card.name, historical.name);
      assert.deepEqual(restored.card.fields, card.fields);
      assert.equal(restored.card.front, card.front);
      assert.equal(restored.card.back, card.back);
      await assert.rejects(verify({...historical, name: historical.name + ' changed'}), /metadata does not match/);

      const tampered = structuredClone(historical);
      tampered.properties.overdraw.front_sha256 = '0'.repeat(64);
      await assert.rejects(verify(tampered), /metadata does not match/);
    }
  }
});
