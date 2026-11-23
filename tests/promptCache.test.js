// agent/client.js: the system message's cache marker on Anthropic models.
//
// The top-level cache_control caches a request up to its last message, so a new chat read the
// cache only when its whole first request matched an earlier one. Two lab chats 47 s apart on
// different pages each paid about $0.0053 to write the same 42K tokens of tools and system prompt.
// The client now also marks the system message, where every chat's request is the same.
//
// The agent loop also passes systemCacheTtl "1h" unless the user turned the hour-long cache off
// in settings (tests/promptCacheSetting.test.js covers that side).
//
// Verified against the client before the marker: the first test fails there (the system content
// stays a string), and the refusal test fails because nothing is sent a second time. Against the
// client before the TTL: both TTL tests fail, the first because the marker has no ttl and the
// second because a refused TTL dropped the whole marker instead of stepping down to five minutes.
// The marker refusal test after them fails there as well, since that client had already dropped
// the marker.
//
// The two refusal tests turn the TTL, then the marker, off for the rest of this process, so they
// run last and in that order, and this file holds no other client tests.

const test = require('node:test');
const assert = require('node:assert');

require('../agent/client.js');
const clientForTest = globalThis.ABChatAgent.client;

const SYSTEM_TEXT_FOR_TEST = 'You are the assistant. Today\'s date: 2026-11-22.';

function okStreamForTest() {
  return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { status: 200 });
}

// Sends one request through the real client with fetch stubbed, and returns every body sent.
async function bodiesSentForTest(modelForTest, messagesForTest, respond, extraParams) {
  const originalFetchForTest = globalThis.fetch;
  const bodiesForTest = [];
  globalThis.fetch = async function (url, opts) {
    bodiesForTest.push(JSON.parse(opts.body));
    return respond ? respond(bodiesForTest.length) : okStreamForTest();
  };
  try {
    await clientForTest.streamCompletion(Object.assign({ model: modelForTest, apiKey: 'k', messages: messagesForTest, sessionId: 'chat-1' }, extraParams));
  } finally {
    globalThis.fetch = originalFetchForTest;
  }
  return bodiesForTest;
}

function chatMessagesForTest() {
  return [
    { role: 'system', content: SYSTEM_TEXT_FOR_TEST },
    { role: 'user', content: '<current_page url="http://localhost/a" />\nStar the Kite project.' }
  ];
}

test('an Anthropic request marks the system message for the cache and keeps the top-level field', async function () {
  const messagesForTest = chatMessagesForTest();
  const bodies = await bodiesSentForTest('anthropic/claude-haiku-5.5', messagesForTest);
  assert.strictEqual(bodies.length, 1);
  assert.deepStrictEqual(bodies[0].messages[0], {
    role: 'system',
    content: [{ type: 'text', text: SYSTEM_TEXT_FOR_TEST, cache_control: { type: 'ephemeral' } }]
  });
  assert.deepStrictEqual(bodies[0].messages[1], messagesForTest[1]);
  assert.deepStrictEqual(bodies[0].cache_control, { type: 'ephemeral' });
  assert.strictEqual(bodies[0].session_id, 'chat-1');
  // The caller keeps its own array for the API log and the next step, unchanged.
  assert.strictEqual(typeof messagesForTest[0].content, 'string');
});

test('two chats on different pages send the same system message, up to its marker', async function () {
  const first = await bodiesSentForTest('anthropic/claude-haiku-5.5', chatMessagesForTest());
  const secondMessages = chatMessagesForTest();
  secondMessages[1] = { role: 'user', content: '<current_page url="http://localhost/b?starred=1" />\nStar the Kite project.' };
  const second = await bodiesSentForTest('anthropic/claude-haiku-5.5', secondMessages);
  assert.deepStrictEqual(first[0].messages[0], second[0].messages[0]);
  assert.notDeepStrictEqual(first[0].messages[1], second[0].messages[1]);
});

test('Gemini and other providers send the system message as before', async function () {
  const gemini = await bodiesSentForTest('google/gemini-2.5-flash', chatMessagesForTest());
  assert.strictEqual(gemini[0].messages[0].content, SYSTEM_TEXT_FOR_TEST);
  assert.deepStrictEqual(gemini[0].cache_control, { type: 'ephemeral' });
  const openai = await bodiesSentForTest('openai/gpt-4.1-nano', chatMessagesForTest());
  assert.strictEqual(openai[0].messages[0].content, SYSTEM_TEXT_FOR_TEST);
  assert.strictEqual(openai[0].cache_control, undefined);
});

test('a request with no plain-text system message is sent unchanged', async function () {
  const noSystem = [{ role: 'user', content: 'hi' }];
  const bodies = await bodiesSentForTest('anthropic/claude-haiku-5.5', noSystem);
  assert.deepStrictEqual(bodies[0].messages, noSystem);
  const partsSystem = [{ role: 'system', content: [{ type: 'text', text: 'x' }] }, { role: 'user', content: 'hi' }];
  const partsBodies = await bodiesSentForTest('anthropic/claude-haiku-5.5', partsSystem);
  assert.deepStrictEqual(partsBodies[0].messages, partsSystem);
});

test('systemCacheTtl 1h puts the hour on the system marker only; the top-level field stays five minutes', async function () {
  const bodies = await bodiesSentForTest('anthropic/claude-haiku-5.5', chatMessagesForTest(), null, { systemCacheTtl: '1h' });
  assert.deepStrictEqual(bodies[0].messages[0].content[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.deepStrictEqual(bodies[0].cache_control, { type: 'ephemeral' });
  // Gemini is not marked, with or without the TTL.
  const gemini = await bodiesSentForTest('google/gemini-2.5-flash', chatMessagesForTest(), null, { systemCacheTtl: '1h' });
  assert.strictEqual(gemini[0].messages[0].content, SYSTEM_TEXT_FOR_TEST);
});

test('an unrelated 400 is not sent again', async function () {
  const bodies = [];
  const originalFetchForTest = globalThis.fetch;
  globalThis.fetch = async function (url, opts) {
    bodies.push(JSON.parse(opts.body));
    return new Response('{"error":{"message":"image too large"}}', { status: 400 });
  };
  try {
    await assert.rejects(
      clientForTest.streamCompletion({ model: 'anthropic/claude-haiku-5.5', apiKey: 'k', messages: chatMessagesForTest() }),
      /OpenRouter error 400: .*image too large/
    );
  } finally {
    globalThis.fetch = originalFetchForTest;
  }
  assert.strictEqual(bodies.length, 1);
});

test('a refused TTL steps down to the five-minute marker, and later requests send that', async function () {
  const bodies = await bodiesSentForTest('anthropic/claude-haiku-5.5', chatMessagesForTest(), function (count) {
    return count === 1
      ? new Response('{"error":{"message":"cache_control.ttl: Extra inputs are not permitted"}}', { status: 400 })
      : okStreamForTest();
  }, { systemCacheTtl: '1h' });
  assert.strictEqual(bodies.length, 2);
  assert.deepStrictEqual(bodies[0].messages[0].content[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.deepStrictEqual(bodies[1].messages[0].content[0].cache_control, { type: 'ephemeral' });
  const later = await bodiesSentForTest('anthropic/claude-haiku-5.5', chatMessagesForTest(), null, { systemCacheTtl: '1h' });
  assert.strictEqual(later.length, 1);
  assert.deepStrictEqual(later[0].messages[0].content[0].cache_control, { type: 'ephemeral' });
});

test('a refused marker is dropped: the request is sent again without it, and later requests leave it off', async function () {
  const bodies = await bodiesSentForTest('anthropic/claude-haiku-5.5', chatMessagesForTest(), function (count) {
    return count === 1
      ? new Response('{"error":{"message":"cache_control is not supported here"}}', { status: 400 })
      : okStreamForTest();
  });
  assert.strictEqual(bodies.length, 2);
  assert.ok(Array.isArray(bodies[0].messages[0].content));
  assert.strictEqual(bodies[1].messages[0].content, SYSTEM_TEXT_FOR_TEST);
  const later = await bodiesSentForTest('anthropic/claude-haiku-5.5', chatMessagesForTest());
  assert.strictEqual(later.length, 1);
  assert.strictEqual(later[0].messages[0].content, SYSTEM_TEXT_FOR_TEST);
});
