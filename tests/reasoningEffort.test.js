// Reasoning effort rules for the composer's effort control (panel/panelReasoningEffort.js).
//
// The model objects mirror what filterChatModelsForPanelRuntime builds from OpenRouter's model
// list, with levels taken from real entries.
// Verified against broken versions before being kept: a resolve that dropped the level when the
// model was not in the list (the "list has not loaded" case fails there), a choose that stored the
// default level as an explicit pick (the "picking the default" case fails there), and a model
// switch that moved to the nearest level instead of the default (the glm case fails there).
// The cases for a model not listed as reasoning by default were checked against two earlier
// versions. Against the one that took default_effort as every model's default, all three fail: a
// Medium pick on Haiku stored nothing, and Mistral's High pick stored nothing. Against the one that
// took Off as their default, all three fail too: an Off pick stored nothing, so it was never sent,
// and Haiku, which thinks with nothing sent (seen in the API log), was shown as Off.
// The cases for a default above High were checked against the version before the cap, with `send`
// standing in as `resolve` (what it sent) and `chatDefault` as the model's default: every capped
// case fails there (GLM 5.4 showed and sent Max, and picking Max stored nothing), and the case for
// models that are not capped passes, so it does not depend on the cap. The model switch case was
// checked against a version that saved the capped level as the chat's level (`resolve` returning
// what `send` returns), where it fails: the chat kept High on GPT, whose default is Medium.
// Run with:
//
//   node --test tests/

const test = require('node:test');
const assert = require('node:assert');

const reasoningEffortForTest = require('../panel/panelReasoningEffort.js');

const OPUS_FOR_TEST = { id: 'anthropic/claude-opus-5.5', supportedEfforts: ['max', 'xhigh', 'high', 'medium', 'low'], reasoningDefaultEffort: 'high', reasoningDefaultOn: true };
const GPT_FOR_TEST = { id: 'openai/gpt-5.5', supportedEfforts: ['xhigh', 'high', 'medium', 'low', 'none'], reasoningDefaultEffort: 'medium', reasoningDefaultOn: true };
const GLM_FOR_TEST = { id: 'z-ai/glm-5.3-flashx-legal', supportedEfforts: ['max', 'high', 'low'], reasoningDefaultEffort: 'high', reasoningDefaultOn: true };
const GPT_PRO_FOR_TEST = { id: 'openai/gpt-5-pro', supportedEfforts: ['high'], reasoningDefaultEffort: 'high', reasoningDefaultOn: true };
// Listed with { mandatory: false } and no default_enabled. That does not say what the model does
// with nothing sent: Haiku 5.5 thinks about as much as at medium. So their default is unknown.
const HAIKU_FOR_TEST = { id: 'anthropic/claude-haiku-5.5', supportedEfforts: ['max', 'xhigh', 'high', 'medium', 'low', 'none'], reasoningDefaultEffort: 'medium', reasoningDefaultOn: false };
const MISTRAL_FOR_TEST = { id: 'mistralai/mistral-medium-3-5', supportedEfforts: ['high', 'none'], reasoningDefaultEffort: 'high', reasoningDefaultOn: false };
// No live model is listed this way without a none level; it still gets a Default row.
const OFF_NO_NONE_FOR_TEST = { id: 'example/off-no-none', supportedEfforts: ['high', 'low'], reasoningDefaultEffort: 'high', reasoningDefaultOn: false };
const NO_DEFAULT_FOR_TEST = { id: 'example/no-default', supportedEfforts: ['high', 'low'], reasoningDefaultEffort: '' };
const PLAIN_FOR_TEST = { id: 'example/plain', supportedEfforts: [], reasoningDefaultEffort: '' };
// Listed with a default above High, which a chat does not start at.
const GLM_MAX_FOR_TEST = { id: 'z-ai/glm-5.4', supportedEfforts: ['max', 'high', 'low'], reasoningDefaultEffort: 'max', reasoningDefaultOn: true };
const KIMI_FOR_TEST = { id: 'moonshotai/kimi-k3', supportedEfforts: ['max', 'high', 'low', 'none'], reasoningDefaultEffort: 'max', reasoningDefaultOn: true };
const FUGU_FOR_TEST = { id: 'sakana/fugu-ultra', supportedEfforts: ['max', 'xhigh', 'high'], reasoningDefaultEffort: 'xhigh', reasoningDefaultOn: true };
// No High level, so the highest level below it.
const QWEN_FOR_TEST = { id: 'qwen/qwen3.8-27b', supportedEfforts: ['xhigh', 'medium', 'low', 'none'], reasoningDefaultEffort: 'xhigh', reasoningDefaultOn: true };
// No live model is listed this way: nothing between Off and its default.
const MAX_OR_OFF_FOR_TEST = { id: 'example/max-or-off', supportedEfforts: ['max', 'xhigh', 'none'], reasoningDefaultEffort: 'max', reasoningDefaultOn: true };

test('levels are listed highest first, once each, with junk dropped and new levels kept last', () => {
  assert.deepStrictEqual(
    reasoningEffortForTest.normalizeSupportedEfforts(['low', 'HIGH', 'none', 'high', 'max', '', 7, 'ultra', 'bad level']),
    ['max', 'high', 'low', 'none', 'ultra']
  );
  assert.deepStrictEqual(reasoningEffortForTest.normalizeSupportedEfforts(null), []);
});

test('the control is offered only when the model has a real choice', () => {
  assert.strictEqual(reasoningEffortForTest.offersChoice(OPUS_FOR_TEST), true);
  assert.strictEqual(reasoningEffortForTest.offersChoice(PLAIN_FOR_TEST), false);
  assert.strictEqual(reasoningEffortForTest.offersChoice(null), false);
  // Its only level is its default, so there is nothing to pick.
  assert.strictEqual(reasoningEffortForTest.offersChoice(GPT_PRO_FOR_TEST), false);
  // One level that is not the default is still a choice.
  assert.strictEqual(reasoningEffortForTest.offersChoice({ supportedEfforts: ['high'], reasoningDefaultEffort: '' }), true);
});

test('a staged level is sent only when the model lists it', () => {
  assert.strictEqual(reasoningEffortForTest.resolve(OPUS_FOR_TEST, 'max'), 'max');
  assert.strictEqual(reasoningEffortForTest.resolve(OPUS_FOR_TEST, 'none'), '');
  assert.strictEqual(reasoningEffortForTest.resolve(GPT_FOR_TEST, 'none'), 'none');
  assert.strictEqual(reasoningEffortForTest.resolve(OPUS_FOR_TEST, ''), '');
  assert.strictEqual(reasoningEffortForTest.resolve(PLAIN_FOR_TEST, 'high'), '');
});

test('a chat keeps its level while the model list has not loaded', () => {
  assert.strictEqual(reasoningEffortForTest.resolve(null, 'xhigh'), 'xhigh');
  assert.strictEqual(reasoningEffortForTest.resolve(null, 'not a level!'), '');
});

test('picking the model default stores nothing, so the chat follows the default', () => {
  assert.strictEqual(reasoningEffortForTest.choose(OPUS_FOR_TEST, 'high'), '');
  assert.strictEqual(reasoningEffortForTest.choose(OPUS_FOR_TEST, 'low'), 'low');
  assert.strictEqual(reasoningEffortForTest.choose(OPUS_FOR_TEST, 'none'), '');
  assert.strictEqual(reasoningEffortForTest.choose(NO_DEFAULT_FOR_TEST, 'high'), 'high');
});

test('on a model switch the level carries over only when the new model lists it', () => {
  // Opus Max to GLM, which lists max: kept.
  assert.strictEqual(reasoningEffortForTest.resolve(GLM_FOR_TEST, 'max'), 'max');
  // GPT Medium to GLM, which has max, high and low but no medium: back to the default, not a guess.
  assert.strictEqual(reasoningEffortForTest.resolve(GLM_FOR_TEST, 'medium'), '');
  // GPT Off to Opus, which cannot turn reasoning off: back to the default.
  assert.strictEqual(reasoningEffortForTest.resolve(OPUS_FOR_TEST, 'none'), '');
});

test('menu rows mark the default level, and its row stores nothing', () => {
  assert.deepStrictEqual(reasoningEffortForTest.menuRows(OPUS_FOR_TEST, ''), [
    { value: 'max', label: 'Max', isDefault: false, checked: false },
    { value: 'xhigh', label: 'Extra high', isDefault: false, checked: false },
    { value: '', label: 'High', isDefault: true, checked: true },
    { value: 'medium', label: 'Medium', isDefault: false, checked: false },
    { value: 'low', label: 'Low', isDefault: false, checked: false }
  ]);
  const rowsForMax = reasoningEffortForTest.menuRows(OPUS_FOR_TEST, 'max');
  assert.deepStrictEqual(rowsForMax.filter((r) => r.checked).map((r) => r.label), ['Max']);
  // GPT lists none, shown as Off.
  assert.strictEqual(reasoningEffortForTest.menuRows(GPT_FOR_TEST, '').slice(-1)[0].label, 'Off');
});

test('a model with no known default gets a Default row first', () => {
  assert.deepStrictEqual(reasoningEffortForTest.menuRows(NO_DEFAULT_FOR_TEST, ''), [
    { value: '', label: 'Default', isDefault: true, checked: true },
    { value: 'high', label: 'High', isDefault: false, checked: false },
    { value: 'low', label: 'Low', isDefault: false, checked: false }
  ]);
});

test('the control shows the level in effect, and whether the user changed it', () => {
  const defaultShown = reasoningEffortForTest.display(OPUS_FOR_TEST, '');
  assert.strictEqual(defaultShown.show, true);
  assert.strictEqual(defaultShown.effort, 'high');
  assert.strictEqual(defaultShown.changed, false);
  assert.strictEqual(defaultShown.off, false);
  assert.strictEqual(defaultShown.title, 'Reasoning effort: High (model default)');

  const maxShown = reasoningEffortForTest.display(OPUS_FOR_TEST, 'max');
  assert.strictEqual(maxShown.changed, true);
  assert.strictEqual(maxShown.effort, 'max');
  assert.strictEqual(maxShown.shortLabel, 'Max');
  assert.strictEqual(maxShown.title, 'Reasoning effort: Max. The model default is High.');

  const offShown = reasoningEffortForTest.display(GPT_FOR_TEST, 'none');
  assert.strictEqual(offShown.off, true);
  assert.strictEqual(offShown.label, 'Off');

  // A level the new model does not list shows the model's default, not the stale pick.
  const staleShown = reasoningEffortForTest.display(GLM_FOR_TEST, 'medium');
  assert.strictEqual(staleShown.effort, 'high');
  assert.strictEqual(staleShown.changed, false);

  const unknownDefault = reasoningEffortForTest.display(NO_DEFAULT_FOR_TEST, '');
  assert.strictEqual(unknownDefault.effort, '');
  assert.strictEqual(unknownDefault.off, false);
  assert.strictEqual(unknownDefault.shortLabel, 'Default');
});

test('a model not listed as reasoning by default shows Default, with every level a pick', () => {
  const haikuShown = reasoningEffortForTest.display(HAIKU_FOR_TEST, '');
  assert.strictEqual(haikuShown.show, true);
  assert.strictEqual(haikuShown.effort, '');
  assert.strictEqual(haikuShown.label, 'Default');
  assert.strictEqual(haikuShown.off, false);
  assert.strictEqual(haikuShown.changed, false);
  assert.strictEqual(haikuShown.title, 'Reasoning effort: model default');

  assert.deepStrictEqual(reasoningEffortForTest.menuRows(HAIKU_FOR_TEST, ''), [
    { value: '', label: 'Default', isDefault: true, checked: true },
    { value: 'max', label: 'Max', isDefault: false, checked: false },
    { value: 'xhigh', label: 'Extra high', isDefault: false, checked: false },
    { value: 'high', label: 'High', isDefault: false, checked: false },
    { value: 'medium', label: 'Medium', isDefault: false, checked: false },
    { value: 'low', label: 'Low', isDefault: false, checked: false },
    { value: 'none', label: 'Off', isDefault: false, checked: false }
  ]);
});

test('on such a model, Off and its default_effort are both sent when picked', () => {
  // Off is sent as none, so it turns thinking off even though the model thinks with nothing sent.
  assert.strictEqual(reasoningEffortForTest.choose(HAIKU_FOR_TEST, 'none'), 'none');
  assert.strictEqual(reasoningEffortForTest.resolve(HAIKU_FOR_TEST, 'none'), 'none');
  const offShown = reasoningEffortForTest.display(HAIKU_FOR_TEST, 'none');
  assert.strictEqual(offShown.changed, true);
  assert.strictEqual(offShown.off, true);
  assert.strictEqual(offShown.title, 'Reasoning effort: Off');

  assert.strictEqual(reasoningEffortForTest.choose(HAIKU_FOR_TEST, 'medium'), 'medium');
  assert.strictEqual(reasoningEffortForTest.resolve(HAIKU_FOR_TEST, 'medium'), 'medium');
  assert.strictEqual(reasoningEffortForTest.display(HAIKU_FOR_TEST, 'medium').title, 'Reasoning effort: Medium');

  // Mistral lists only High and Off. Both are picks that are sent.
  assert.strictEqual(reasoningEffortForTest.offersChoice(MISTRAL_FOR_TEST), true);
  assert.strictEqual(reasoningEffortForTest.choose(MISTRAL_FOR_TEST, 'high'), 'high');
  assert.strictEqual(reasoningEffortForTest.choose(MISTRAL_FOR_TEST, 'none'), 'none');
  assert.deepStrictEqual(reasoningEffortForTest.menuRows(MISTRAL_FOR_TEST, 'none').map((r) => [r.label, r.value, r.checked]), [
    ['Default', '', false],
    ['High', 'high', false],
    ['Off', 'none', true]
  ]);
});

test('such a model without a none level gets the Default row and no Off', () => {
  assert.deepStrictEqual(reasoningEffortForTest.menuRows(OFF_NO_NONE_FOR_TEST, ''), [
    { value: '', label: 'Default', isDefault: true, checked: true },
    { value: 'high', label: 'High', isDefault: false, checked: false },
    { value: 'low', label: 'Low', isDefault: false, checked: false }
  ]);
  assert.strictEqual(reasoningEffortForTest.choose(OFF_NO_NONE_FOR_TEST, 'high'), 'high');
  assert.strictEqual(reasoningEffortForTest.choose(OFF_NO_NONE_FOR_TEST, 'none'), '');
});

test('a model object without reasoningDefaultOn keeps default_effort as its default', () => {
  const withoutFlag = { id: 'example/no-flag', supportedEfforts: ['high', 'medium', 'none'], reasoningDefaultEffort: 'medium' };
  assert.strictEqual(reasoningEffortForTest.display(withoutFlag, '').effort, 'medium');
  assert.strictEqual(reasoningEffortForTest.choose(withoutFlag, 'medium'), '');
});

// The model picker's brain mark and Reasoning filter. Checked against the rule they used before,
// the listing's on-by-default flag alone: the Haiku and Mistral cases fail there.
test('a model is marked as reasoning when it is listed on by default or lists a level to pick', () => {
  assert.strictEqual(reasoningEffortForTest.reasons(OPUS_FOR_TEST), true);
  assert.strictEqual(reasoningEffortForTest.reasons(GPT_PRO_FOR_TEST), true);
  // Listed without the flag, but it reasons with nothing sent, and its levels can turn it on.
  assert.strictEqual(reasoningEffortForTest.reasons(HAIKU_FOR_TEST), true);
  assert.strictEqual(reasoningEffortForTest.reasons(MISTRAL_FOR_TEST), true);
  // No flag and nothing the effort control could send: Off alone, or no levels (Claude Haiku 4.5).
  assert.strictEqual(reasoningEffortForTest.reasons({ id: 'example/off-only', supportedEfforts: ['none'], reasoningDefaultEffort: '', reasoningDefaultOn: false }), false);
  assert.strictEqual(reasoningEffortForTest.reasons({ id: 'anthropic/claude-haiku-4.5', supportedEfforts: [], reasoningDefaultEffort: '', reasoningDefaultOn: false }), false);
  assert.strictEqual(reasoningEffortForTest.reasons(PLAIN_FOR_TEST), false);
  assert.strictEqual(reasoningEffortForTest.reasons(null), false);
});

test('a default above High starts the chat at High, sent as High, with nothing saved', () => {
  assert.strictEqual(reasoningEffortForTest.modelDefault(GLM_MAX_FOR_TEST), 'max');
  assert.strictEqual(reasoningEffortForTest.chatDefault(GLM_MAX_FOR_TEST), 'high');
  // The chat saves '' and the request carries High.
  assert.strictEqual(reasoningEffortForTest.resolve(GLM_MAX_FOR_TEST, ''), '');
  assert.strictEqual(reasoningEffortForTest.send(GLM_MAX_FOR_TEST, ''), 'high');
  assert.strictEqual(reasoningEffortForTest.send(KIMI_FOR_TEST, ''), 'high');
  assert.strictEqual(reasoningEffortForTest.send(FUGU_FOR_TEST, ''), 'high');

  const shown = reasoningEffortForTest.display(GLM_MAX_FOR_TEST, '');
  assert.strictEqual(shown.effort, 'high');
  assert.strictEqual(shown.label, 'High');
  assert.strictEqual(shown.changed, false);
  assert.strictEqual(shown.title, 'Reasoning effort: High (default). The model default is Max.');
});

test('a model with no High level starts at the highest level below High', () => {
  assert.strictEqual(reasoningEffortForTest.chatDefault(QWEN_FOR_TEST), 'medium');
  assert.strictEqual(reasoningEffortForTest.send(QWEN_FOR_TEST, ''), 'medium');
  assert.strictEqual(reasoningEffortForTest.display(QWEN_FOR_TEST, '').effort, 'medium');
  assert.strictEqual(reasoningEffortForTest.choose(QWEN_FOR_TEST, 'medium'), '');
});

test('the model\'s own default above High is a pick, stored and sent', () => {
  assert.strictEqual(reasoningEffortForTest.choose(GLM_MAX_FOR_TEST, 'max'), 'max');
  assert.strictEqual(reasoningEffortForTest.send(GLM_MAX_FOR_TEST, 'max'), 'max');
  assert.strictEqual(reasoningEffortForTest.choose(GLM_MAX_FOR_TEST, 'high'), '');
  assert.strictEqual(reasoningEffortForTest.choose(QWEN_FOR_TEST, 'xhigh'), 'xhigh');

  assert.deepStrictEqual(reasoningEffortForTest.menuRows(GLM_MAX_FOR_TEST, ''), [
    { value: 'max', label: 'Max', isDefault: false, checked: false },
    { value: '', label: 'High', isDefault: true, checked: true },
    { value: 'low', label: 'Low', isDefault: false, checked: false }
  ]);
  assert.deepStrictEqual(reasoningEffortForTest.menuRows(GLM_MAX_FOR_TEST, 'max').filter((r) => r.checked).map((r) => r.label), ['Max']);

  const maxShown = reasoningEffortForTest.display(GLM_MAX_FOR_TEST, 'max');
  assert.strictEqual(maxShown.changed, true);
  assert.strictEqual(maxShown.effort, 'max');
  assert.strictEqual(maxShown.title, 'Reasoning effort: Max. The default is High. The model default is Max.');
});

test('a capped chat with a level the model does not list is sent the capped default', () => {
  // Medium carried over from another model; GLM 5.4 has no medium, so the chat is on its default.
  assert.strictEqual(reasoningEffortForTest.send(GLM_MAX_FOR_TEST, 'medium'), 'high');
  assert.strictEqual(reasoningEffortForTest.display(GLM_MAX_FOR_TEST, 'medium').effort, 'high');
});

test('a chat on a capped default follows the next model\'s default after a switch', () => {
  // The chat saved '' on GLM 5.4, not High, so GPT runs at its own Medium with nothing sent.
  const savedOnGlm = reasoningEffortForTest.resolve(GLM_MAX_FOR_TEST, '');
  assert.strictEqual(savedOnGlm, '');
  assert.strictEqual(reasoningEffortForTest.resolve(GPT_FOR_TEST, savedOnGlm), '');
  assert.strictEqual(reasoningEffortForTest.send(GPT_FOR_TEST, savedOnGlm), '');
  assert.strictEqual(reasoningEffortForTest.display(GPT_FOR_TEST, savedOnGlm).effort, 'medium');
});

test('a default at or below High, an unknown default, or one with nothing to cap to is not capped', () => {
  [OPUS_FOR_TEST, GPT_FOR_TEST, GLM_FOR_TEST, GPT_PRO_FOR_TEST, HAIKU_FOR_TEST, MISTRAL_FOR_TEST, PLAIN_FOR_TEST, NO_DEFAULT_FOR_TEST].forEach((modelForTest) => {
    assert.strictEqual(reasoningEffortForTest.send(modelForTest, ''), '', modelForTest.id);
  });
  assert.strictEqual(reasoningEffortForTest.send(null, ''), '');
  // The list has not loaded: the chat's level is still sent.
  assert.strictEqual(reasoningEffortForTest.send(null, 'xhigh'), 'xhigh');
  assert.strictEqual(reasoningEffortForTest.send(OPUS_FOR_TEST, 'max'), 'max');

  // Dropping to Off is not a lower level, so this model keeps Max.
  assert.strictEqual(reasoningEffortForTest.chatDefault(MAX_OR_OFF_FOR_TEST), 'max');
  assert.strictEqual(reasoningEffortForTest.send(MAX_OR_OFF_FOR_TEST, ''), '');
  assert.strictEqual(reasoningEffortForTest.display(MAX_OR_OFF_FOR_TEST, '').title, 'Reasoning effort: Max (model default)');

  // A listing that does not say reasoning is on: sending High could turn on thinking that was off.
  const offByDefaultHigh = { id: 'example/off-xhigh', supportedEfforts: ['xhigh', 'high', 'none'], reasoningDefaultEffort: 'xhigh', reasoningDefaultOn: false };
  assert.strictEqual(reasoningEffortForTest.send(offByDefaultHigh, ''), '');
  assert.strictEqual(reasoningEffortForTest.display(offByDefaultHigh, '').label, 'Default');
});
