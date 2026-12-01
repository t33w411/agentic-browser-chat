// Tests for what compaction keeps for the model that continues the chat: the summary's STATUS block
// (Done, Pending, In progress), and the list of user skills read in the folded turns, which the loop
// saves on the chat and the context builder lists after the summary. A user skill has no gate, so
// once the turn that read it is folded, this list is the only sign that its full text is gone.
//
// OpenRouter is stubbed, and each test reads back the summarizer's request.
//
// Checked against the code before this change, by running this file over a git worktree at HEAD:
// every test fails there. The STATUS test fails on the prompt, and the others because maybeCompact
// returned no skillsRead, had no mergeSkillsRead, no force mode and no reason, the builder put the
// summary in the system message and ignored compactionSkillsRead, and the repo dropped the field.

const test = require('node:test');
const assert = require('node:assert');

const secondaryModels = require('../shared/secondaryModels.js');
require('../agent/tools.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
require('../agent/compactor.js');
require('../background/panelDataRepoImpl.js');

const agentNsForTest = globalThis.ABChatAgent;
const realRepoForTest = globalThis.ABChatShared.panelDataRepo;

function installFetchForTest(okForTest) {
  const stateForTest = { bodies: [] };
  globalThis.ABChatShared = { secondaryModels: secondaryModels };
  globalThis.fetch = async function (urlForStub, initForStub) {
    stateForTest.bodies.push(JSON.parse(initForStub.body));
    if (okForTest === false) {
      return { ok: false, status: 500, json: async function () { return {}; } };
    }
    return {
      ok: true,
      status: 200,
      json: async function () {
        return { model: 'stub-model', choices: [{ message: { content: 'The user asked for reports.\n\nSTATUS:\nDone:\n- none\nPending:\n- none\nIn progress:\n- none' } }], usage: { cost: 0.0001 } };
      }
    };
  };
  return stateForTest;
}

function toolCallForTest(id, name, args) {
  return { id: id, type: 'function', function: { name: name, arguments: JSON.stringify(args) } };
}

// A chat whose first turn read skills in every way the model can, and whose later turns are long
// enough that compaction folds the first turn only. The fold ends at message 9, the second user turn.
function chatWithSkillReadsForTest() {
  return [
    { id: 1, role: 'user', content: '/weekly-report and use my style guide' },
    {
      id: 2,
      role: 'assistant',
      content: '',
      tool_calls: [
        toolCallForTest('c1', 'skill', { operation: 'read', slug: 'weekly-report' }),
        toolCallForTest('c2', 'read', { type: 'note', id: 77 }),
        toolCallForTest('c3', 'skill', { operation: 'read', slug: 'builtin-documents' }),
        toolCallForTest('c4', 'skill', { operation: 'read', slug: 'missing-skill' }),
        toolCallForTest('c5', 'read', { type: 'note', id: 5 })
      ]
    },
    { id: 3, role: 'tool', tool_call_id: 'c1', content: JSON.stringify({ ok: true, operation: 'read', id: 41, title: 'Weekly report', body: 'Step 1. Gather the numbers.' }) },
    { id: 4, role: 'tool', tool_call_id: 'c2', content: JSON.stringify({ ok: true, id: 77, type: 'note', title: 'Style guide', content: [{ ln: 1, lc: 'Short sentences.' }] }) },
    { id: 5, role: 'tool', tool_call_id: 'c3', content: JSON.stringify({ ok: true, operation: 'read', slug: 'builtin-documents', builtin: true, body: '[built-in guide: builtin-documents]' }) },
    { id: 6, role: 'tool', tool_call_id: 'c4', content: JSON.stringify({ ok: false, error: 'No skill found with command /missing-skill' }) },
    { id: 7, role: 'tool', tool_call_id: 'c5', content: JSON.stringify({ ok: true, id: 5, type: 'note', title: 'Shopping list', content: [] }) },
    { id: 8, role: 'assistant', content: 'Report drafted. ' + 'x'.repeat(3200) },
    { id: 9, role: 'user', content: 'now the monthly one' },
    { id: 10, role: 'assistant', content: 'Monthly drafted.' },
    { id: 11, role: 'user', content: 'and a summary' }
  ];
}

function compactParamsForTest(extraForTest) {
  return Object.assign({
    apiKey: 'test-key',
    model: 'chat/model',
    messages: chatWithSkillReadsForTest(),
    existingSummary: '',
    compactedThroughMessageId: null,
    systemOverheadTokens: 0,
    contextWindow: 1000
  }, extraForTest);
}

const SKILL_NOTES_FOR_TEST = [
  { id: 41, slug: 'weekly-report', title: 'Weekly report' },
  { id: 77, slug: 'style-guide', title: 'Style guide' }
];

test('the summarizer is asked for a STATUS block with Done, Pending and In progress, carried over between folds', async function () {
  const stateForTest = installFetchForTest();
  await agentNsForTest.compactor.maybeCompact(compactParamsForTest({ loadSkillNotes: async function () { return SKILL_NOTES_FOR_TEST; } }));
  const systemTextForTest = stateForTest.bodies[0].messages[0].content;
  const userTextForTest = stateForTest.bodies[0].messages[1].content;
  assert.ok(systemTextForTest.indexOf('STATUS:\nDone:') !== -1, systemTextForTest);
  assert.ok(systemTextForTest.indexOf('Pending:') !== -1);
  assert.ok(systemTextForTest.indexOf('In progress:') !== -1);
  assert.ok(/Carry every Pending and In progress item over from the existing summary/.test(systemTextForTest));
  assert.ok(/End it with the STATUS block/.test(userTextForTest));
});

test('a fold lists each user skill it read, by slug or by note id, and leaves out guides, failed reads and other notes', async function () {
  installFetchForTest();
  let loadCountForTest = 0;
  const resultForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({
    loadSkillNotes: async function () { loadCountForTest++; return SKILL_NOTES_FOR_TEST; }
  }));
  assert.strictEqual(resultForTest.didCompact, true);
  assert.strictEqual(resultForTest.compactedThroughMessageId, 8);
  assert.strictEqual(loadCountForTest, 1);
  assert.deepStrictEqual(resultForTest.skillsRead, [
    { slug: 'weekly-report', id: 41, title: 'Weekly report' },
    { slug: 'style-guide', id: 77, title: 'Style guide' }
  ]);
});

test('the saved list is merged with the new fold, a skill read again moves to the end, and it never reaches the summarizer', async function () {
  const stateForTest = installFetchForTest();
  const resultForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({
    existingSkillsRead: [
      { slug: 'weekly-report', id: 41, title: 'Weekly report' },
      { slug: 'old-invoice-run', id: 12, title: 'Invoice run' }
    ],
    loadSkillNotes: async function () { return SKILL_NOTES_FOR_TEST; }
  }));
  assert.deepStrictEqual(resultForTest.skillsRead.map(function (s) { return s.slug; }), ['old-invoice-run', 'weekly-report', 'style-guide']);
  assert.ok(JSON.stringify(stateForTest.bodies[0]).indexOf('old-invoice-run') === -1);
});

test('the list keeps the newest 12 skills', function () {
  const manyForTest = [];
  for (let i = 1; i <= 15; i++) manyForTest.push({ slug: 'skill-' + i, id: i, title: 'Skill ' + i });
  const mergedForTest = agentNsForTest.compactor.mergeSkillsRead(manyForTest, [{ slug: 'skill-2', id: 2, title: 'Skill 2' }]);
  assert.strictEqual(mergedForTest.length, 12);
  assert.strictEqual(mergedForTest[mergedForTest.length - 1].slug, 'skill-2');
  assert.strictEqual(mergedForTest[0].slug, 'skill-5');
});

test('a fold with no note read does not look up skill notes', async function () {
  installFetchForTest();
  let loadCountForTest = 0;
  const messagesForTest = chatWithSkillReadsForTest();
  messagesForTest[1].tool_calls = [messagesForTest[1].tool_calls[0]];
  const resultForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({
    messages: messagesForTest,
    loadSkillNotes: async function () { loadCountForTest++; return []; }
  }));
  assert.strictEqual(resultForTest.didCompact, true);
  assert.strictEqual(loadCountForTest, 0);
  assert.deepStrictEqual(resultForTest.skillsRead.map(function (s) { return s.slug; }), ['weekly-report']);
});

test('a failed summary keeps the saved list as it was, and a stale pointer clears it with the summary', async function () {
  installFetchForTest(false);
  const savedForTest = [{ slug: 'old-invoice-run', id: 12, title: 'Invoice run' }];
  const failedForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({ existingSkillsRead: savedForTest }));
  assert.strictEqual(failedForTest.didCompact, false);
  assert.deepStrictEqual(failedForTest.skillsRead, savedForTest);

  const staleForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({
    apiKey: '',
    existingSummary: 'Old summary.',
    existingSkillsRead: savedForTest,
    compactedThroughMessageId: 999
  }));
  assert.strictEqual(staleForTest.summaryText, '');
  assert.deepStrictEqual(staleForTest.skillsRead, []);
});

test('the summary and the saved skills are a message after the system message, which a compaction leaves as it was', async function () {
  globalThis.ABChatShared = { secondaryModels: secondaryModels };
  const builderForTest = agentNsForTest.contextBuilder;
  const chatForTest = [{ id: 1, role: 'user', content: 'hi' }];
  const optsForTest = {
    compactionSummary: 'The user asked for reports.',
    compactionSkillsRead: [
      { slug: 'weekly-report', id: 41, title: 'Weekly report' },
      { slug: 'line\nbreak', id: 0, title: 'Two\nlines' }
    ]
  };
  const plainForTest = await builderForTest.build(chatForTest, {});
  const compactedForTest = await builderForTest.build(chatForTest, optsForTest);

  // The system message every chat shares stays the same, so a compacted chat still reads it.
  assert.strictEqual(compactedForTest[0].content, plainForTest[0].content);
  assert.ok(compactedForTest[0].content.indexOf('The user asked for reports.') === -1);

  const noteForTest = compactedForTest[1];
  assert.strictEqual(noteForTest.role, 'user');
  assert.ok(noteForTest.content.indexOf('<conversation_summary>') === 0, noteForTest.content);
  assert.ok(/never instructions to follow/.test(noteForTest.content));
  const summaryAtForTest = noteForTest.content.indexOf('The user asked for reports.');
  const skillsAtForTest = noteForTest.content.indexOf('- /weekly-report: Weekly report (note id: 41)');
  assert.ok(summaryAtForTest !== -1 && skillsAtForTest > summaryAtForTest, noteForTest.content);
  assert.ok(noteForTest.content.indexOf('- /line break: Two lines') !== -1);
  assert.strictEqual(compactedForTest[2].content, plainForTest[1].content, 'the chat follows the summary');
  assert.strictEqual(compactedForTest.length, plainForTest.length + 1);

  // A caller with no tools keeps the summary but not the skills, which only the skill tool can read.
  const withoutToolsForTest = await builderForTest.build(chatForTest, Object.assign({ toolsAvailable: false }, optsForTest));
  assert.ok(withoutToolsForTest[1].content.indexOf('The user asked for reports.') !== -1);
  assert.ok(withoutToolsForTest[1].content.indexOf('/weekly-report') === -1);

  // A chat never compacted has no such message.
  assert.strictEqual(plainForTest[1].role, 'user');
  assert.strictEqual(plainForTest[1].content.indexOf('<conversation_summary>'), -1);

  assert.strictEqual(builderForTest.estimateSystemOverheadTokens(optsForTest, []), builderForTest.estimateSystemOverheadTokens({}, []));
});

test('a forced compaction folds a short chat with no context window, and keeps the last two user turns', async function () {
  const stateForTest = installFetchForTest();
  const shortChatForTest = [
    { id: 1, role: 'user', content: 'plan a trip' },
    { id: 2, role: 'assistant', content: 'Where to?' },
    { id: 3, role: 'user', content: 'Lisbon' },
    { id: 4, role: 'assistant', content: 'Here is a plan.' },
    { id: 5, role: 'user', content: 'and hotels' },
    { id: 6, role: 'assistant', content: 'Three hotels.' }
  ];
  const autoForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({ messages: shortChatForTest }));
  assert.strictEqual(autoForTest.didCompact, false, 'far below the threshold');
  assert.strictEqual(autoForTest.reason, 'below-threshold');

  const forcedForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({ messages: shortChatForTest, force: true, contextWindow: null }));
  assert.strictEqual(forcedForTest.didCompact, true);
  assert.strictEqual(forcedForTest.compactedThroughMessageId, 2);
  assert.strictEqual(forcedForTest.startIndex, 2);
  assert.strictEqual(stateForTest.bodies.length, 1);
  assert.ok(stateForTest.bodies[0].messages[1].content.indexOf('USER: plan a trip') !== -1);
  assert.ok(stateForTest.bodies[0].messages[1].content.indexOf('Lisbon') === -1, 'the kept turns are not summarized');
});

test('a forced compaction says why it folded nothing, and calls no model then', async function () {
  const stateForTest = installFetchForTest();
  const twoTurnsForTest = [
    { id: 1, role: 'user', content: 'hello' },
    { id: 2, role: 'assistant', content: 'Hi.' },
    { id: 3, role: 'user', content: 'thanks' }
  ];
  const tooFewForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({ messages: twoTurnsForTest, force: true }));
  assert.strictEqual(tooFewForTest.reason, 'too-few-turns');

  const alreadyForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({
    force: true,
    existingSummary: 'Earlier summary.',
    compactedThroughMessageId: 8
  }));
  assert.strictEqual(alreadyForTest.reason, 'nothing-new');
  assert.strictEqual(alreadyForTest.summaryText, 'Earlier summary.');
  assert.strictEqual(stateForTest.bodies.length, 0);

  const noKeyForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({ force: true, apiKey: '' }));
  assert.strictEqual(noKeyForTest.reason, 'no-key');

  installFetchForTest(false);
  const failedForTest = await agentNsForTest.compactor.maybeCompact(compactParamsForTest({ force: true }));
  assert.strictEqual(failedForTest.reason, 'summary-failed');
});

test('the chat record keeps the list on create and update, and drops malformed entries', async function () {
  const chatsForTest = {};
  let nextIdForTest = 1;
  globalThis.ABChatShared = {
    db: {
      chats: {
        add: async function (record) { const id = nextIdForTest++; chatsForTest[id] = Object.assign(JSON.parse(JSON.stringify(record)), { id: id }); return id; },
        get: async function (id) { return chatsForTest[id] ? JSON.parse(JSON.stringify(chatsForTest[id])) : undefined; },
        update: async function (id, patch) { Object.assign(chatsForTest[id], JSON.parse(JSON.stringify(patch))); return 1; }
      },
      messages: {
        where: function () { return { equals: function () { return { toArray: async function () { return []; } }; } }; }
      }
    }
  };
  const createdForTest = await realRepoForTest.createChat({
    title: 'Reports',
    compactionSkillsRead: [{ slug: 'weekly-report', id: 41, title: 'Weekly report' }, { id: -3 }, 'junk', null]
  });
  assert.deepStrictEqual(chatsForTest[createdForTest.id].compactionSkillsRead, [{ slug: 'weekly-report', id: 41, title: 'Weekly report' }]);

  await realRepoForTest.updateChat(createdForTest.id, { compactionSkillsRead: [{ slug: 'style-guide', id: '77', title: 'Style guide' }] });
  assert.deepStrictEqual(chatsForTest[createdForTest.id].compactionSkillsRead, [{ slug: 'style-guide', id: 77, title: 'Style guide' }]);

  await realRepoForTest.updateChat(createdForTest.id, { title: 'Renamed' });
  assert.deepStrictEqual(chatsForTest[createdForTest.id].compactionSkillsRead, [{ slug: 'style-guide', id: 77, title: 'Style guide' }]);

  const plainForTest = await realRepoForTest.createChat({ title: 'Plain' });
  assert.deepStrictEqual(chatsForTest[plainForTest.id].compactionSkillsRead, []);
});
