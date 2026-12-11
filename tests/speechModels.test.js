// How the OpenRouter speech models are billed, for the Read aloud and Voiceover pickers and the
// voiceover's cost estimate (shared/speechModels.js). The prices are the catalog's, 2026-12-10.
//
// Checked against the old rule, which called a model free when its input price was zero: Seed
// Audio, which has an output price only, came out free, sorted first, and gave a voiceover cost of
// $0. Run with:
//
//   node --test tests/

const test = require('node:test');
const assert = require('node:assert');

const rules = require('../shared/speechModels.js');

const speech = function (id, name, prompt, completion) {
  return { id: id, name: name, architecture: { output_modalities: ['speech'] }, supported_voices: ['a', 'b'], pricing: { prompt: prompt, completion: completion } };
};
const CATALOG = [
  speech('bytedance-seed/seed-audio-1-5', 'ByteDance Seed: Seed Audio 1.5', '0', '0.0025'),
  speech('google/gemini-2.5-flash-tts', 'Google: Gemini 2.5 Flash TTS', '0.0000005', '0.00001'),
  speech('hexgrad/kokoro-82m', 'hexgrad: Kokoro 82M', '0.00000099', '0'),
  speech('heygen/heygen-voice-1-turbo:free', 'HeyGen: HeyGen Voice Turbo (free)', '0', '0'),
  speech('x-ai/grok-voice-tts-1.0', 'Grok Voice TTS 1.0', '0.000015', '0'),
  { id: 'vendor/no-voices', name: 'No voices', architecture: { output_modalities: ['speech'] }, supported_voices: [], pricing: { prompt: '0', completion: '0' } },
  { id: 'vendor/text', name: 'Text model', architecture: { output_modalities: ['text'] }, supported_voices: ['a'], pricing: { prompt: '0', completion: '0' } }
];

test('a speech model with no input price but an output price is not free', function () {
  const records = rules.fromCatalog(CATALOG);
  const seed = records.find(function (record) { return record.id === 'bytedance-seed/seed-audio-1-5'; });
  assert.strictEqual(rules.billing(seed), 'unlisted');
  assert.strictEqual(seed.isFree, false);
  assert.strictEqual(rules.priceNote(seed), 'priced by the sound made; unit not listed');
  assert.strictEqual(rules.characterPricePerMillion(seed), null, 'no estimate, rather than $0');
});

test('each kind of billing gets its own label and estimate', function () {
  const byId = {};
  rules.fromCatalog(CATALOG).forEach(function (record) { byId[record.id] = record; });
  assert.strictEqual(rules.priceNote(byId['hexgrad/kokoro-82m']), '$0.99 per million characters');
  assert.strictEqual(rules.characterPricePerMillion(byId['hexgrad/kokoro-82m']), 0.99);
  assert.strictEqual(rules.priceNote(byId['google/gemini-2.5-flash-tts']), '$0.50 in, $10.00 out per million tokens');
  assert.strictEqual(rules.characterPricePerMillion(byId['google/gemini-2.5-flash-tts']), null);
  assert.strictEqual(rules.characterPricePerMillion(byId['heygen/heygen-voice-1-turbo:free']), 0);
  assert.strictEqual(rules.priceNote(byId['x-ai/grok-voice-tts-1.0']), '$15.00 per million characters');
});

test('the list keeps speech models with voices, free and per-character first, cheapest first', function () {
  assert.deepStrictEqual(rules.fromCatalog(CATALOG).map(function (record) { return record.id; }), [
    'heygen/heygen-voice-1-turbo:free',
    'hexgrad/kokoro-82m',
    'x-ai/grok-voice-tts-1.0',
    'google/gemini-2.5-flash-tts',
    'bytedance-seed/seed-audio-1-5'
  ]);
});

test('a list cached by the old rule is read by its prices, not its stored free flag', function () {
  const cached = [
    { id: 'bytedance-seed/seed-audio-1-5', name: 'Seed Audio 1.5', voices: ['a'], promptCostPerMillion: 0, completionCostPerMillion: 2500, isFree: true },
    { id: 'hexgrad/kokoro-82m', name: 'Kokoro 82M', voices: ['a'], promptCostPerMillion: 0.99, completionCostPerMillion: 0, isFree: false }
  ];
  assert.strictEqual(rules.priceNote(cached[0]), 'priced by the sound made; unit not listed');
  assert.deepStrictEqual(cached.slice().sort(rules.compare).map(function (record) { return record.id; }),
    ['hexgrad/kokoro-82m', 'bytedance-seed/seed-audio-1-5']);
});

// Read aloud showed "HeyGen: HeyGen Voice Turbo (free) -- [free]". Checked against the old note,
// which said free whatever the name.
test('a free model whose name already says free gets no note, so its label says it once', function () {
  const byId = {};
  rules.fromCatalog(CATALOG).forEach(function (record) { byId[record.id] = record; });
  assert.strictEqual(rules.priceNote(byId['heygen/heygen-voice-1-turbo:free']), '');
  assert.strictEqual(rules.priceNote({ id: 'vendor/voice', name: 'Plain Voice', promptCostPerMillion: 0, completionCostPerMillion: 0 }), 'free');
});
