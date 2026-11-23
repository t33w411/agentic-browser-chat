// Files move between extension contexts in pieces (shared/byteTransfer.js), because Chrome refuses
// any extension message over 64 MiB. The panel used to send an upload as an array of numbers, about
// 3.6 characters a byte, so every file from about 17 MB failed with "Message exceeded maximum
// allowed size of 64MiB" though the panel allowed 50 MB. A file the agent made went to the worker
// whole as well, and came back whole when it was read, so one over about 48 MB was lost.
//
// The last test runs the worker's files (the transfer module, the repo and background/dbHandler.js)
// in a vm context of their own, and the offscreen side's real repo proxy (shared/panelDataRepo.js)
// and view_file in this one. Every message between them is serialized and refused over 64 MiB, as
// Chrome refuses it, and a 50 MB generated document is written, read back and drawn.
//
// Checked against the code before this change: with the proxy sending the write whole, the last
// test fails with "Message exceeded maximum allowed size of 64MiB"; with the handler replying with
// the whole row, it fails on the read the same way. The pack test fails there because packFields
// did not exist, and the surrogate test fails because a cut could fall inside a pair. The 50 MB
// shape test was checked against the old upload: an array of numbers for 50 MB is about 190 MB.

const test = require('node:test');
const assert = require('node:assert');

const transfer = require('../shared/byteTransfer.js');

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const LIMIT_BYTES_FOR_TEST = 64 * 1024 * 1024;
const DOCX_MIME_FOR_TEST = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function bytesForTest(length) {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = (i * 31 + 7) & 255;
  return bytes;
}

test('base64 round trip, and pieces that each decode on their own and join to the whole', function () {
  for (const length of [0, 1, 2, 3, 4, 5, 1000, 70001]) {
    const bytes = bytesForTest(length);
    const base64 = transfer.base64FromBytes(bytes);
    assert.strictEqual(base64, Buffer.from(bytes).toString('base64'), 'matches Node for ' + length);
    assert.deepStrictEqual(Array.from(transfer.bytesFromBase64(base64)), Array.from(bytes));
    const pieces = transfer.split(base64, 16);
    assert.strictEqual(pieces.join(''), base64);
    pieces.forEach(function (piece, index) {
      if (index < pieces.length - 1) assert.strictEqual(piece.length % 4, 0);
      assert.doesNotThrow(function () { transfer.bytesFromBase64(piece); });
    });
  }
  // A size that is not a multiple of 4 is rounded down to one.
  assert.ok(transfer.split('A'.repeat(100), 10).slice(0, -1).every(function (piece) { return piece.length === 8; }));
});

test('a 50 MB file goes as messages that each fit under the 64 MiB limit', function () {
  const base64 = 'A'.repeat(Math.ceil(50 * 1024 * 1024 / 3) * 4);
  const pieces = transfer.split(base64);
  assert.strictEqual(pieces.length, 9);
  const largest = JSON.stringify({ action: transfer.CHUNK_ACTION, to: 'worker', transferId: 'bt-x', index: 0, count: 9, data: pieces[0] });
  assert.ok(largest.length < LIMIT_BYTES_FOR_TEST / 4, 'a piece is under a quarter of the limit');
  // The old shape: one array of numbers. Bytes of 100 and over take four characters with the comma.
  assert.ok(50 * 1024 * 1024 * 3.5 > LIMIT_BYTES_FOR_TEST, 'the array of numbers could never fit');
});

test('the receiver assembles pieces in any order, answers only for its role, and gives a transfer once', function () {
  const receiver = transfer.createReceiver('worker');
  const piece = function (index, data, extra) {
    return Object.assign({ action: transfer.CHUNK_ACTION, to: 'worker', transferId: 't1', index: index, count: 3, data: data }, extra || {});
  };
  assert.strictEqual(receiver.receive(piece(0, 'AAAA', { to: 'offscreen' })), null, 'a piece for another role gets no answer');
  assert.strictEqual(receiver.receive({ action: 'somethingElse' }), null);
  assert.deepStrictEqual(receiver.receive(piece(2, 'CC==')), { ok: true, received: 1, count: 3 });
  assert.deepStrictEqual(receiver.receive(piece(0, 'AAAA')), { ok: true, received: 2, count: 3 });
  assert.strictEqual(receiver.take('t1'), null, 'not whole yet');
  assert.deepStrictEqual(receiver.receive(piece(0, 'AAAA')), { ok: true, received: 2, count: 3 }, 'a repeated piece counts once');
  receiver.receive(piece(1, 'BBBB'));
  assert.strictEqual(receiver.take('t1'), 'AAAABBBBCC==');
  assert.strictEqual(receiver.take('t1'), null, 'taken once');
  assert.strictEqual(receiver.heldChars(), 0);
  assert.strictEqual(receiver.receive(piece(5, 'AAAA')).ok, false, 'an index past the count is refused');
  assert.strictEqual(receiver.receive(piece(0, 'AAAA', { count: 0 })).ok, false);
});

test('a transfer nobody takes is dropped after a while, and one past the size limit is refused', function () {
  let clock = 1000;
  const receiver = transfer.createReceiver('worker', function () { return clock; });
  receiver.receive({ action: transfer.CHUNK_ACTION, to: 'worker', transferId: 'old', index: 0, count: 1, data: 'AAAA' });
  clock += transfer.STALE_MS + 1;
  assert.strictEqual(receiver.take('old'), null);
  assert.strictEqual(receiver.heldChars(), 0);
  const big = 'A'.repeat(transfer.MAX_TRANSFER_CHARS / 2 + 4);
  assert.strictEqual(receiver.receive({ action: transfer.CHUNK_ACTION, to: 'worker', transferId: 'big', index: 0, count: 3, data: big }).ok, true);
  const refused = receiver.receive({ action: transfer.CHUNK_ACTION, to: 'worker', transferId: 'big', index: 1, count: 3, data: big });
  assert.strictEqual(refused.ok, false);
  assert.match(refused.error, /too large/);
  assert.strictEqual(receiver.heldChars(), 0, 'the refused transfer is dropped whole');
});

test('send waits for each answer, tries again after silence, and stops at a refusal', async function () {
  const receiver = transfer.createReceiver('offscreen');
  const base64 = transfer.base64FromBytes(bytesForTest(1000));
  let silentOnce = true;
  const sent = [];
  const transferId = await transfer.send(base64, {
    to: 'offscreen',
    chunkChars: 100,
    wait: async function () {},
    sendMessage: async function (message) {
      sent.push(message.index);
      if (message.index === 3 && silentOnce) { silentOnce = false; return null; }
      return receiver.receive(message);
    }
  });
  assert.strictEqual(receiver.take(transferId), base64);
  assert.deepStrictEqual(sent.slice(0, 5), [0, 1, 2, 3, 3], 'the unanswered piece is sent again');
  await assert.rejects(transfer.send(base64, {
    to: 'offscreen',
    wait: async function () {},
    sendMessage: async function () { return { ok: false, error: 'The file is too large to transfer.' }; }
  }), /too large/);
  let attempts = 0;
  await assert.rejects(transfer.send(base64, {
    to: 'offscreen',
    wait: async function () {},
    sendMessage: async function () { attempts++; return null; }
  }), /could not be handed over/);
  assert.strictEqual(attempts, transfer.SEND_ATTEMPTS);
});

// A right-click image's size was 0.75 of the whole data URL, header and padding included. Checked
// against that: it is wrong for every case below, by 16 to 18 bytes for a PNG.
test('dataUrlByteLength gives the bytes a data URL holds', function () {
  for (const length of [0, 1, 2, 3, 4, 5, 1000, 70001]) {
    const bytes = bytesForTest(length);
    const url = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64');
    assert.strictEqual(transfer.dataUrlByteLength(url), length, 'base64 of ' + length + ' bytes');
  }
  assert.strictEqual(transfer.dataUrlByteLength('data:text/plain;charset=utf-8,caf%C3%A9%20au%20lait'), Buffer.byteLength('café au lait'));
  assert.strictEqual(transfer.dataUrlByteLength('data:,hello'), 5);
  assert.strictEqual(transfer.dataUrlByteLength('https://example.com/a.png'), 0);
  assert.strictEqual(transfer.dataUrlByteLength(''), 0);
});

test('a cut never falls inside a surrogate pair, so text other than base64 can go too', function () {
  const text = 'abc\u{1F600}defg\u{1F600}';
  const pieces = transfer.split(text, 4);
  assert.strictEqual(pieces.join(''), text);
  pieces.forEach(function (piece) {
    const last = piece.charCodeAt(piece.length - 1);
    assert.ok(!(last >= 0xD800 && last <= 0xDBFF), 'no piece ends with the first half of a pair: ' + JSON.stringify(piece));
  });
});

test('packFields sends only the large fields ahead, as text or JSON, and unpackFields puts them back', async function () {
  const receiver = transfer.createReceiver('worker');
  const sendMessage = async function (message) { return receiver.receive(JSON.parse(JSON.stringify(message))); };
  const big = 'B'.repeat(transfer.INLINE_MAX_CHARS + 8);
  const images = [{ base64: 'C'.repeat(transfer.INLINE_MAX_CHARS), contentType: 'image/png', width: 2, height: 1 }];
  const message = { action: 'x', html: big, title: 'small', images: images, note: 'short' };
  const packed = await transfer.packFields(message, ['html', 'images', 'title', 'missing'], { to: 'worker', chunkChars: 1024 * 1024, sendMessage: sendMessage });
  assert.strictEqual(packed.html, undefined);
  assert.strictEqual(packed.images, undefined);
  assert.strictEqual(packed.title, 'small', 'a small field stays in the message');
  assert.deepStrictEqual(Object.keys(packed.__transfers).sort(), ['html', 'images']);
  assert.strictEqual(packed.__transfers.images.json, true);
  assert.ok(JSON.stringify(packed).length < 1000, 'the message itself is small');
  assert.strictEqual(message.html, big, 'the caller\'s message is left as it was');
  const whole = transfer.unpackFields(packed, receiver);
  assert.deepStrictEqual(whole, message);
  assert.throws(function () { transfer.unpackFields(packed, receiver); }, /did not arrive whole/, 'a transfer is taken once');
  const small = { action: 'x', html: '<p>hi</p>' };
  assert.deepStrictEqual(await transfer.packFields(small, ['html'], { to: 'worker', sendMessage: sendMessage }), small, 'nothing small is sent ahead');
});

// The worker's side: its own globals, as the service worker has.
function workerContextForTest() {
  const context = vm.createContext({ console: console, atob: atob, btoa: btoa, setTimeout: setTimeout, clearTimeout: clearTimeout });
  const root = path.join(__dirname, '..');
  ['shared/byteTransfer.js', 'background/panelDataRepoImpl.js', 'background/dbHandler.js'].forEach(function (file) {
    vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), context, { filename: file });
  });
  const rows = new Map();
  let nextId = 1;
  context.ABChatShared.db = {
    attachmentBlobs: {
      add: async function (row) { const id = nextId++; rows.set(id, Object.assign({}, row, { id: id })); return id; },
      get: async function (id) { return rows.has(id) ? Object.assign({}, rows.get(id)) : undefined; }
    }
  };
  const receiver = context.ABChatShared.byteTransfer.listen('worker', { addListener: function () {} });
  return { context: context, rows: rows, receiver: receiver, handleDbOp: context.ABChatBackground.dbHandler.handleDbOp };
}

// chrome.runtime as the offscreen document sees it: each message and each answer is serialized,
// and one over 64 MiB is refused the way Chrome refuses it.
function channelForTest(worker) {
  const seen = { messages: 0, largest: 0 };
  function size(value) {
    const bytes = Buffer.byteLength(JSON.stringify(value));
    seen.largest = Math.max(seen.largest, bytes);
    return bytes;
  }
  const runtime = {
    lastError: undefined,
    sendMessage: function (message, callback) {
      seen.messages++;
      if (size(message) > LIMIT_BYTES_FOR_TEST) {
        throw new Error('Error in invocation of runtime.sendMessage(optional string extensionId, any message, optional object options, optional function callback): Message exceeded maximum allowed size of 64MiB.');
      }
      const copy = JSON.parse(JSON.stringify(message));
      const answer = function (reply) {
        setTimeout(function () {
          if (reply !== undefined && size(reply) > LIMIT_BYTES_FOR_TEST) {
            runtime.lastError = { message: 'Message exceeded maximum allowed size of 64MiB.' };
            callback(undefined);
            runtime.lastError = undefined;
            return;
          }
          callback(reply === undefined ? undefined : JSON.parse(JSON.stringify(reply)));
        }, 0);
      };
      if (copy.action === transfer.CHUNK_ACTION) {
        answer(worker.receiver.receive(copy) || undefined);
        return;
      }
      if (copy.action === 'dbOp') {
        worker.handleDbOp(copy, answer);
        return;
      }
      answer(undefined);
    }
  };
  return { runtime: runtime, seen: seen };
}

test('a 50 MB generated document is written, read back and drawn with no message over 64 MiB', async function () {
  const worker = workerContextForTest();
  const channel = channelForTest(worker);
  globalThis.chrome = { runtime: channel.runtime };
  globalThis.ABChatShared = { byteTransfer: transfer };
  require('../shared/panelDataRepo.js');
  const proxy = globalThis.ABChatShared.panelDataRepo;

  // A "PDF" of 50 MB: a header view_file can recognize, then filler.
  const bytes = Buffer.alloc(50 * 1024 * 1024, 7);
  bytes.write('%PDF-1.4 large', 0, 'latin1');
  const dataUrl = 'data:application/pdf;base64,' + bytes.toString('base64');
  assert.ok(Buffer.byteLength(JSON.stringify({ dataUrl: dataUrl })) > LIMIT_BYTES_FOR_TEST, 'the file alone is past the cap');

  const created = await proxy.createAttachmentBlob({ name: 'large.pdf', kind: 'generated_document', mimeType: 'application/pdf', dataUrl: dataUrl, size: bytes.length, textContent: 'A large file.' });
  assert.ok(created && created.id > 0);
  assert.strictEqual(created.dataUrl, '', 'the reply leaves the file out');
  assert.strictEqual(created.hasBytes, true);
  const stored = worker.rows.get(created.id);
  assert.strictEqual(stored.dataUrl === dataUrl, true, 'the worker stored the whole file');
  assert.strictEqual(stored.textContent, 'A large file.');
  assert.strictEqual(stored.__transfers, undefined);

  const light = await proxy.getAttachmentBlob(created.id, { bytes: false });
  assert.strictEqual(light.dataUrl, '');
  assert.strictEqual(light.hasBytes, true);
  const whole = await proxy.getAttachmentBlob(created.id);
  assert.strictEqual(whole.dataUrl === dataUrl, true, 'the whole file comes back');
  assert.strictEqual(whole.dataUrlInSlices, undefined);
  assert.strictEqual(whole.textContent, 'A large file.');

  // view_file in the offscreen document reads it through the same proxy.
  const fileRules = require('../agent/fileViewRules.js');
  require('../agent/tools.js');
  require('../agent/documentGeneration.js');
  require('../agent/toolExec.js');
  let drawnLength = 0;
  let drawnHead = '';
  globalThis.ABChatOffscreen = {
    fileViewRender: {
      renderPdf: async function (drawnBytes, options) {
        drawnLength = drawnBytes.length;
        drawnHead = Buffer.from(drawnBytes.slice(0, 14)).toString('latin1');
        const plan = fileRules.planPages(1, options.pages);
        options.reserve(plan);
        return { numPages: 1, plan: plan, pictures: [{ pages: [1], sheet: false, dataUrl: 'data:image/jpeg;base64,/9j/' }], blank: [], failed: [] };
      }
    }
  };
  const viewed = await globalThis.ABChatAgent.executeTool('view_file', { blob_id: created.id }, { iteration: 1, viewBudget: fileRules.createBudget() });
  assert.strictEqual(viewed.ok, true, JSON.stringify(viewed));
  assert.strictEqual(drawnLength, bytes.length);
  assert.strictEqual(drawnHead, '%PDF-1.4 large');

  assert.ok(channel.seen.largest < LIMIT_BYTES_FOR_TEST / 2, 'the largest message was ' + channel.seen.largest + ' bytes');
  assert.ok(channel.seen.messages > 20, 'the file went in pieces and came back in slices');
});
