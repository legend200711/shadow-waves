/**
 * Unit tests for the studio's colour maths (no browser needed):
 *   node legends/studio/tests/keying.test.mjs
 */
import assert from 'node:assert/strict';
import * as K from '../js/engine/keying.js';

let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log('  ✓', name); };
const c = hex => K.hexToRgb(hex);
const alpha = (hex, keyHex, intensity = 0.5, softness = 0.3) => {
  // same mapping as the engine (green-screen.js frameState)
  const key = K.keyInfo(c(keyHex));
  return K.chromaAlpha(K.keyDistance(...c(hex), key), 0.15 + intensity * 0.85, 0.03 + softness * 0.5);
};

console.log('keying');
test('YCbCr round trip', () => {
  for (const hex of ['#00b140', '#0047bb', '#c08060', '#ffffff', '#000000', '#123456']) {
    const rgb = c(hex), back = K.fromYCbCr(...K.toYCbCr(...rgb));
    rgb.forEach((v, i) => assert.ok(Math.abs(v - back[i]) < 1e-6, hex));
  }
});
test('green screen: the screen, its shadows and highlights are removed', () => {
  for (const hex of ['#00b140', '#00b040', '#007a2c', '#005a20', '#30d070', '#10a050']) assert.ok(alpha(hex, K.KEY_PRESETS.green) < 0.05, hex);
});
test('green screen: skin, hair, clothes and neutrals are kept', () => {
  for (const hex of ['#c08060', '#8d5524', '#f1c27d', '#2b1d14', '#000000', '#ffffff', '#808080', '#d02030', '#1d3a8a', '#e0d0b0']) assert.ok(alpha(hex, K.KEY_PRESETS.green) > 0.95, hex);
});
test('blue screen keys blue and keeps green clothes', () => {
  for (const hex of ['#0047bb', '#003a99', '#2060d0']) assert.ok(alpha(hex, K.KEY_PRESETS.blue) < 0.05, hex);
  for (const hex of ['#20a040', '#c08060', '#808080', '#f1c27d']) assert.ok(alpha(hex, K.KEY_PRESETS.blue) > 0.95, hex);
});
test('custom colour (magenta) keys only magenta', () => {
  assert.ok(alpha('#e020c0', '#e020c0') < 0.01);
  assert.ok(alpha('#00b140', '#e020c0') > 0.95);
  assert.ok(alpha('#c08060', '#e020c0') > 0.9);
});
test('intensity widens what is removed', () => {
  const edge = '#4a9a60'; // a greenish edge pixel
  assert.ok(alpha(edge, K.KEY_PRESETS.green, 0.9) < alpha(edge, K.KEY_PRESETS.green, 0.2));
});
test('softness gives a gradual edge', () => {
  const key = K.keyInfo(c(K.KEY_PRESETS.green));
  const vals = [0.5, 0.6, 0.7, 0.8].map(d => K.chromaAlpha(d, 0.55, 0.4));
  for (let i = 1; i < vals.length; i++) assert.ok(vals[i] > vals[i - 1]);
  assert.ok(key.mag > 0.3);
});
test('spill removal neutralises a green cast and leaves skin alone', () => {
  const key = K.keyInfo(c(K.KEY_PRESETS.green));
  const tinted = c('#80b080');
  const fixed = K.despill(...tinted, key, 1);
  assert.ok(fixed[1] - (fixed[0] + fixed[2]) / 2 < (tinted[1] - (tinted[0] + tinted[2]) / 2) * 0.3, 'green excess reduced');
  const [y0] = K.toYCbCr(...tinted), [y1] = K.toYCbCr(...fixed);
  assert.ok(Math.abs(y0 - y1) < 0.01, 'brightness kept');
  const skin = c('#c08060');
  assert.deepEqual(K.despill(...skin, key, 1), skin);
});
test('foreground separation shrinks and grows the matte', () => {
  assert.equal(K.separate(0.5, 0), 0.5);
  assert.ok(K.separate(0.5, 0.6) < 0.5);
  assert.ok(K.separate(0.5, -0.4) > 0.5);
  assert.equal(K.separate(1, 1), 1);
  assert.equal(K.separate(0, -0.5), 0);
});
test('clean plate: unchanged pixels removed, a person kept, a soft shadow tolerated', () => {
  const wall = c('#b0a898');
  assert.ok(K.plateAlpha(K.plateDistance(...wall, ...wall), 0.5, 0.3) < 0.01);
  assert.ok(K.plateAlpha(K.plateDistance(...c('#3a2a20'), ...wall), 0.5, 0.3) > 0.95);
  const shadow = wall.map(v => v * 0.85);
  assert.ok(K.plateAlpha(K.plateDistance(...shadow, ...wall), 0.5, 0.3) < 0.5);
});
test('AI confidence threshold', () => {
  assert.ok(K.aiAlpha(0.9, 0.5, 0.3) > 0.99);
  assert.ok(K.aiAlpha(0.1, 0.5, 0.3) < 0.01);
});
test('auto-detect finds the screen colour at the edges', () => {
  const w = 64, h = 48, data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4, person = x > 20 && x < 44 && y > 10;
    data.set(person ? [192, 128, 96, 255] : [0, 177, 64, 255], o);
  }
  const rgb = K.guessKeyColor(data, w, h);
  assert.equal(K.rgbToHex(rgb), '#00b140');
});
test('hex helpers', () => {
  assert.equal(K.rgbToHex(c('#39ff88')), '#39ff88');
  assert.equal(K.hexToRgb('nope'), null);
});
console.log(`\n${passed} passed`);
