// agent/pageMessageRules.js: which text page_act reports as what the page said after an action.
// The tab finds the text (agent/toolExec.js); these rules decide what is new, what repeats, what a
// field error is, and how much goes into one result. The DOM side is covered by the browser suite
// tests/browser/extension/pageFeedback.mjs.
//
// Checked against the code before this change: page_act results had no messages field at all, so
// every test here fails there (the module did not exist), and the browser suite's message checks
// fail on the old toolExec.js, which read the alert text and kept only a boolean.

const test = require('node:test');
const assert = require('node:assert');

const rules = require('../agent/pageMessageRules.js');

test('only text that was not there before the action is reported', function () {
  const appeared = rules.appeared(['Cookies are used on this site', '3 items'], ['Cookies are used on this site', '3 items', 'Profile saved'], []);
  assert.deepStrictEqual(appeared, [{ text: 'Profile saved' }]);
});

test('a text that came and went during the action is reported as gone', function () {
  const appeared = rules.appeared([], [], ['Saving...', 'Saved']);
  assert.deepStrictEqual(appeared, [{ text: 'Saving...', gone: true }, { text: 'Saved', gone: true }]);
});

test('a text seen during the action and still there is reported once, not as gone', function () {
  const appeared = rules.appeared([], ['Saved'], ['Saved']);
  assert.deepStrictEqual(appeared, [{ text: 'Saved' }]);
});

test('a second identical toast after the action is new, since texts are counted', function () {
  const appeared = rules.appeared(['Item added'], ['Item added', 'Item added'], []);
  assert.deepStrictEqual(appeared, [{ text: 'Item added' }]);
});

test('a text held inside a longer one is reported once, as the longer one', function () {
  const appeared = rules.appeared([], ['Email is invalid', 'Error: Email is invalid. Fix it to continue.'], []);
  assert.deepStrictEqual(appeared, [{ text: 'Error: Email is invalid. Fix it to continue.' }]);
});

// Checked against the rules before the collapse: the Gmail case there gives "9 selected" and six
// gone counts, and the two order toasts were kept as they are here.
test('a gone text that differs from a shown one only in its numbers is dropped as an earlier state', function () {
  const seen = ['3 selected', '4 selected', '5 selected', '6 selected', '7 selected', '8 selected', '9 selected'];
  assert.deepStrictEqual(rules.appeared(['2 selected'], ['9 selected'], seen), [{ text: '9 selected' }]);
  assert.deepStrictEqual(rules.appeared([], ['Uploading 100%'], ['Uploading 40%', 'Saved', 'Uploading 100%']),
    [{ text: 'Uploading 100%' }, { text: 'Saved', gone: true }]);
});

test('gone texts with numbers stay when no shown text is like them', function () {
  assert.deepStrictEqual(rules.appeared([], [], ['Order 12 saved', 'Order 13 saved']),
    [{ text: 'Order 12 saved', gone: true }, { text: 'Order 13 saved', gone: true }]);
  assert.deepStrictEqual(rules.appeared([], ['Order 13 saved', 'Draft saved'], ['Draft saved']),
    [{ text: 'Order 13 saved' }, { text: 'Draft saved' }]);
});

test('whitespace and case do not make a text new, and long text is cut', function () {
  assert.deepStrictEqual(rules.appeared(['No  results\nfound'], ['no results found'], []), []);
  const long = 'x'.repeat(500);
  const appeared = rules.appeared([], [long], []);
  assert.strictEqual(appeared[0].text.length, rules.LIMITS.textChars);
  assert.ok(appeared[0].text.endsWith('...'));
});

test('an empty text is never a message', function () {
  assert.deepStrictEqual(rules.appeared([''], ['', '   '], ['']), []);
});

test('a field error is reported when it is new or its text changed, never when it is unchanged', function () {
  const before = [
    { id: 1, field: 'Email', ref: 12, message: 'Required' },
    { id: 2, field: 'Name', ref: 13, message: 'Too short' }
  ];
  const after = [
    { id: 1, field: 'Email', ref: 12, message: 'Enter a valid email address' },
    { id: 2, field: 'Name', ref: 13, message: 'Too short' },
    { id: 3, field: 'Phone', ref: null, message: '' }
  ];
  assert.deepStrictEqual(rules.fieldErrors(before, after), [
    { text: 'Enter a valid email address', field: 'Email', ref: 12 },
    { text: 'This field is marked invalid.', field: 'Phone' }
  ]);
});

test('a browser refusal is marked browser', function () {
  const errors = rules.fieldErrors([], [{ id: 4, field: 'Email', ref: 9, message: 'Please fill out this field.', browser: true }]);
  assert.deepStrictEqual(errors, [{ text: 'Please fill out this field.', field: 'Email', ref: 9, browser: true }]);
});

test('a submit attempt is a submit click or Enter in a form that validates', function () {
  assert.strictEqual(rules.isSubmitAttempt({ action: 'click', isSubmitControl: true, inForm: true }), true);
  assert.strictEqual(rules.isSubmitAttempt({ action: 'press', keys: 'Enter', inForm: true }), true);
  assert.strictEqual(rules.isSubmitAttempt({ action: 'press', keys: 'Shift+Enter', inForm: true }), true);
  assert.strictEqual(rules.isSubmitAttempt({ action: 'click', isSubmitControl: false, inForm: true }), false);
  assert.strictEqual(rules.isSubmitAttempt({ action: 'click', isSubmitControl: true, inForm: false }), false);
  assert.strictEqual(rules.isSubmitAttempt({ action: 'click', isSubmitControl: true, inForm: true, formNoValidate: true }), false);
  assert.strictEqual(rules.isSubmitAttempt({ action: 'press', keys: 'Tab', inForm: true }), false);
  assert.strictEqual(rules.isSubmitAttempt({ action: 'type', inForm: true }), false);
});

test('field errors come first, a message repeating one is dropped, and the total is capped', function () {
  const errors = [{ text: 'Enter a valid email address', field: 'Email', ref: 12 }];
  const appeared = [{ text: 'Email Enter a valid email address' }, { text: 'Please fix the errors below' }];
  assert.deepStrictEqual(rules.messages(appeared, errors), [
    { text: 'Enter a valid email address', field: 'Email', ref: 12 },
    { text: 'Please fix the errors below' }
  ]);
  const many = [];
  for (let i = 0; i < 20; i++) many.push({ text: 'Message ' + i });
  assert.strictEqual(rules.messages(many, []).length, rules.LIMITS.messages);
  assert.strictEqual(rules.messages([], []), null);
});

test('the selector covers live regions, alerts and the usual toast and error classes, and not chat bubbles', function () {
  ['[role="alert"]', '[role="status"]', '[aria-live="polite"]', '[class*="toast" i]', '[class*="error" i]', '[class*="empty-state" i]'].forEach(function (part) {
    assert.ok(rules.SELECTOR.indexOf(part) !== -1, part);
  });
  assert.ok(rules.SELECTOR.indexOf('message') === -1, 'message classes match every chat bubble');
  assert.ok(rules.SELECTOR.indexOf('banner') === -1);
});
