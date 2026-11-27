import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {derivePackInstances} from './collection.js';
import {PATTERN_VERSION, renderPatternSvg, applyPattern, clearPattern, renderFaceFoilSvg} from './pattern-art.js';

const opening = '000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f';
const digest = svg => createHash('sha256').update(svg, 'utf8').digest('hex');
const sides = ['front', 'back'];

test('existing v1 collectibles keep their canonical artwork when the game updates', () => {
  const instance = {version: 1, skinId: 'aurora', seed: opening};
  assert.equal(digest(renderPatternSvg(instance, 'front')), '9f2320a7a1226fa98b5743b9daf54f1124dd4cd2a3c18d9815309e5c6e390002');
  assert.equal(digest(renderPatternSvg(instance, 'back')), 'ab7f1af253dc58abc6106d82c93663c20b3df27e005ee0bbc8601cc5c8740348');
});

test('a pack reproduces three distinct, self-contained two-sided prints', async () => {
  const originals = await derivePackInstances(opening, 'atelier');
  const restored = await derivePackInstances(opening, 'atelier');
  assert.equal(originals.length, 3);
  const prints = new Set();
  for (const [i, instance] of originals.entries()) {
    assert.equal(instance.version, PATTERN_VERSION);
    const styles = new Map();
    const face = {dataset: {}, style: {
      setProperty: (name, value) => styles.set(name, value),
      removeProperty: name => styles.delete(name)
    }};
    applyPattern(face, instance);
    assert.equal(face.dataset.patternInstance, instance.id);
    const foil = renderFaceFoilSvg(instance);
    assert.equal(foil, renderFaceFoilSvg(restored[i]));
    assert.ok([...styles.values()].some(value => value.includes(Buffer.from(foil).toString('base64'))));
    for (const side of sides) {
      const svg = renderPatternSvg(instance, side);
      assert.equal(svg, renderPatternSvg(restored[i], side));
      assert.match(svg, /^<svg\b/);
      assert.doesNotMatch(svg, /<image\b|<script\b|\b(?:href|src)=["'](?:https?:|\/|\.\/)/i);
      const encoded = styles.get(side === 'back' ? '--deck-art' : '--face-art');
      assert.equal(encoded, 'url(data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') + ')');
      prints.add(digest(svg));
    }
    styles.set('--card-offset', '4px');
    clearPattern(face);
    assert.equal(face.dataset.patternInstance, undefined);
    assert.deepEqual([...styles], [['--card-offset', '4px']]);
  }
  assert.equal(prints.size, 6);
});

test('changing only the last seed byte changes both illustrations within one finish', () => {
  const hashes = sides.map(() => new Set());
  for (let value = 0; value < 32; value++) {
    const seed = '0'.repeat(62) + value.toString(16).padStart(2, '0');
    const instance = {seed, skinId: 'aurora', version: 1};
    sides.forEach((side, i) => hashes[i].add(digest(renderPatternSvg(instance, side))));
  }
  hashes.forEach(results => assert.equal(results.size, 32));
});
