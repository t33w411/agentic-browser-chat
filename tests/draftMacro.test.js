// draft_macro in agent/toolExec.js: the agent drafts a macro from the page steps the chat already
// took. The steps come from agent/macroRules.js (tests/macroRules.test.js covers how), never from
// the model; this file covers what the tool itself refuses and what the model is offered.
//
// Checked against agent/toolExec.js before this change: every executeTool test fails there, since
// draft_macro was not a tool and executeTool answered it as unknown. The round test also fails
// against a tool with no callsInMessage check, which drafts anyway.

const test = require('node:test');
const assert = require('node:assert');

require('../agent/macroRules.js');
require('../agent/tools.js');
require('../agent/toolExec.js');

const agentNsForTest = globalThis.ABChatAgent;

function callForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args) } };
}

function phoneChatForTest() {
  const items = [{ ref: 3, role: 'textbox', name: 'Phone number' }, { ref: 4, role: 'button', name: 'Save phone' }];
  return [
    { id: 1, role: 'user', content: 'Save my phone as 0803 555 0199 and make it a macro' },
    { id: 2, role: 'assistant', content: '', tool_calls: [callForTest('o1', 'page_observe', {})] },
    { id: 3, role: 'tool', tool_call_id: 'o1', content: JSON.stringify({ ok: true, page: { url: 'https://example.com/account' }, items: items }) },
    { id: 4, role: 'assistant', content: '', tool_calls: [callForTest('a1', 'page_act', { action: 'type', ref: 3, text: '0803 555 0199' })] },
    { id: 5, role: 'tool', tool_call_id: 'a1', content: JSON.stringify({ ok: true, effect: 'typed into field', items: items }) },
    { id: 6, role: 'assistant', content: '', tool_calls: [callForTest('a2', 'page_act', { action: 'click', ref: 4 })] },
    { id: 7, role: 'tool', tool_call_id: 'a2', content: JSON.stringify({ ok: true, effect: 'clicked (synthetic); page reacted', messages: [{ text: 'Phone number saved' }] }) },
    { id: 8, role: 'assistant', content: '', tool_calls: [callForTest('d1', 'draft_macro', { title: 'Save my phone number' })] }
  ];
}

function contextForTest(overrides) {
  return { draftMacro: Object.assign({ messages: phoneChatForTest(), messageId: 8, callsInMessage: 1, earlierCalls: 0 }, overrides || {}) };
}

test('draft_macro drafts the steps the chat took, and the model gets them in words', async function () {
  const result = await agentNsForTest.executeTool('draft_macro', { title: 'Save my phone number' }, contextForTest());
  assert.strictEqual(result.ok, true, result.error);
  assert.strictEqual(result.drafted, true);
  assert.strictEqual(result.title, 'Save my phone number');
  assert.deepStrictEqual(result.steps, [
    '1. Type the Phone number you give into "Phone number" (textbox)',
    '2. Click "Save phone" (button), then wait for "Phone number saved" to appear'
  ]);
  assert.deepStrictEqual(result.asked_each_run, ['Phone number (this time "0803 555 0199")']);
  assert.match(result.next, /review screen, which opens when your reply ends; you cannot save it/);
});

test('draft_macro with nothing done yet says so and says what to do, without failing', async function () {
  const messages = [
    { id: 1, role: 'user', content: 'make me a macro that saves my phone number' },
    { id: 2, role: 'assistant', content: '', tool_calls: [callForTest('d1', 'draft_macro', {})] }
  ];
  const result = await agentNsForTest.executeTool('draft_macro', {}, contextForTest({ messages: messages, messageId: 2 }));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.drafted, false);
  assert.match(result.notice, /no page steps a macro can repeat/);
  assert.match(result.next, /ask them before a click that sends, posts, pays or deletes, and end your turn/);
  assert.ok(!('error' in result), 'the panel shows a result with an error as a failed step');
});

test('draft_macro refuses a call made beside others, since their results were not saved yet', async function () {
  const result = await agentNsForTest.executeTool('draft_macro', {}, contextForTest({ callsInMessage: 2 }));
  assert.strictEqual(result.ok, false);
  assert.match(result.error, /Nothing was drafted\. Call draft_macro on its own/);
});

test('draft_macro stops after its calls for the run are used up', async function () {
  const limit = agentNsForTest.macroRules.LIMITS.draftCallsPerRun;
  assert.strictEqual((await agentNsForTest.executeTool('draft_macro', {}, contextForTest({ earlierCalls: limit - 1 }))).drafted, true);
  const over = await agentNsForTest.executeTool('draft_macro', {}, contextForTest({ earlierCalls: limit }));
  assert.strictEqual(over.ok, false);
  assert.match(over.error, new RegExp('already ran ' + limit + ' times in this run'));
});

test('draft_macro refuses wrong argument types, and runs only in the loop', async function () {
  assert.match((await agentNsForTest.executeTool('draft_macro', { leave_out: '1' }, contextForTest())).error, /leave_out must be a list/);
  assert.match((await agentNsForTest.executeTool('draft_macro', { starts_at: 3 }, contextForTest())).error, /starts_at must be text/);
  assert.match((await agentNsForTest.executeTool('draft_macro', { title: ['x'] }, contextForTest())).error, /title must be text/);
  assert.match((await agentNsForTest.executeTool('draft_macro', {}, {})).error, /runs in the agent loop/);
  assert.match((await agentNsForTest.executeTool('draft_macro', { starts_at: 'Nothing like this' }, contextForTest())).error, /None of the last 1 requests in this chat begins with "Nothing like this"/);
});

test('the model is offered draft_macro with no way to pass steps, and the skill tool points to it', function () {
  const def = agentNsForTest.buildToolDefs().find(function (entry) { return entry.function && entry.function.name === 'draft_macro'; });
  assert.ok(def, 'draft_macro is in what a request sends');
  assert.deepStrictEqual(Object.keys(def.function.parameters.properties).sort(), ['leave_out', 'starts_at', 'title']);
  assert.match(def.function.description, /You never write the steps/);
  const skillDef = agentNsForTest.buildToolDefs('extreme').find(function (entry) { return entry.function && entry.function.name === 'skill'; });
  assert.match(skillDef.function.description, /use draft_macro instead/, 'at every model tier');
});
