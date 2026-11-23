// An attached PDF keeps the file as well as its text, as a DOCX already did, so view_file can draw
// its pages. This covers the three places that keep the bytes cheap: a re-attached file gets a copy
// that has them (background/panelDataRepoImpl.js, findAttachmentBlobByContentHash with withBytes),
// the context builder reads each attachment's row without them on every request (getAttachmentBlob
// with { bytes: false }), and view_file draws an attached PDF from them.
//
// Checked against the code before this change: the withBytes test fails there, because the first
// match was returned whatever it held, so a file first attached as text only stayed text only; the
// bytes: false test fails, because the option was ignored and the whole row came back; the context
// builder test fails, because a file chip's row was read with its bytes; and the view_file test
// fails on the old refusal, which said every attached PDF is stored as text. Its first half, drawing
// an attached PDF that has bytes, passes there, as it should: view_file never refused a PDF that had
// them, there just were none.

const test = require('node:test');
const assert = require('node:assert');

require('../background/panelDataRepoImpl.js');
const repoImplForTest = globalThis.ABChatShared.panelDataRepo;
const fileRules = require('../agent/fileViewRules.js');
require('../agent/tools.js');
require('../agent/documentGeneration.js');
require('../agent/toolExec.js');
require('../agent/builtinGuides.js');
require('../agent/contextBuilder.js');
const agentNsForTest = globalThis.ABChatAgent;

const PDF_DATA_URL_FOR_TEST = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4 test').toString('base64');
const JPEG_FOR_TEST = 'data:image/jpeg;base64,/9j/AAAA';

function installDbForTest(rows) {
  globalThis.ABChatShared.db = {
    attachmentBlobs: {
      get: async function (id) { return rows[id] ? Object.assign({ id: id }, rows[id]) : undefined; },
      where: function (field) {
        return {
          equals: function (value) {
            return {
              toArray: async function () {
                return Object.keys(rows).map(Number).sort(function (a, b) { return a - b; })
                  .filter(function (id) { return rows[id][field] === value; })
                  .map(function (id) { return Object.assign({ id: id }, rows[id]); });
              }
            };
          }
        };
      }
    }
  };
}

const IDENTITY_FOR_TEST = { name: 'report.pdf', mimeType: 'application/pdf', kind: 'file' };

test('a re-attached PDF prefers a stored copy that holds the file, and falls back to one that does not', async function () {
  installDbForTest({
    3: { name: 'report.pdf', mimeType: 'application/pdf', kind: 'file', contentHash: 'h1', textContent: 'old text', dataUrl: '' },
    8: { name: 'report.pdf', mimeType: 'application/pdf', kind: 'file', contentHash: 'h1', textContent: 'old text', dataUrl: PDF_DATA_URL_FOR_TEST },
    9: { name: 'other.pdf', mimeType: 'application/pdf', kind: 'file', contentHash: 'h2', textContent: 'scan text', dataUrl: '' }
  });
  const withBytes = await repoImplForTest.findAttachmentBlobByContentHash('h1', Object.assign({ withBytes: true }, IDENTITY_FOR_TEST));
  assert.strictEqual(withBytes.id, 8, 'the copy with the file wins over an earlier one without');
  // Only a text-only copy: it is still returned, so the worker can copy its text into a new row
  // instead of parsing, or transcribing, the file again.
  const textOnly = await repoImplForTest.findAttachmentBlobByContentHash('h2', { name: 'other.pdf', mimeType: 'application/pdf', kind: 'file', withBytes: true });
  assert.strictEqual(textOnly.id, 9);
  assert.strictEqual(textOnly.dataUrl, '');
  // A format that keeps no bytes asks as before and gets the first match.
  const plain = await repoImplForTest.findAttachmentBlobByContentHash('h1', IDENTITY_FOR_TEST);
  assert.strictEqual(plain.id, 3);
  assert.strictEqual(await repoImplForTest.findAttachmentBlobByContentHash('h1', { name: 'renamed.pdf', mimeType: 'application/pdf', kind: 'file', withBytes: true }), null);
});

test('a row read with bytes: false comes without its file and says whether it has one', async function () {
  installDbForTest({
    8: { name: 'report.pdf', mimeType: 'application/pdf', kind: 'file', textContent: 'the text', dataUrl: PDF_DATA_URL_FOR_TEST },
    9: { name: 'notes.txt', mimeType: 'text/plain', kind: 'file', textContent: 'plain', dataUrl: '' }
  });
  const light = await repoImplForTest.getAttachmentBlob(8, { bytes: false });
  assert.strictEqual(light.dataUrl, '');
  assert.strictEqual(light.hasBytes, true);
  assert.strictEqual(light.textContent, 'the text');
  assert.strictEqual((await repoImplForTest.getAttachmentBlob(9, { bytes: false })).hasBytes, false);
  assert.strictEqual((await repoImplForTest.getAttachmentBlob(8)).dataUrl, PDF_DATA_URL_FOR_TEST, 'no option reads the whole row');
  // The proxy sends a missing option as null.
  assert.strictEqual((await repoImplForTest.getAttachmentBlob(8, null)).dataUrl, PDF_DATA_URL_FOR_TEST);
});

test('the context builder reads a file chip\'s row without its file, and an image chip\'s with it', async function () {
  const reads = [];
  globalThis.ABChatShared = {
    panelDataRepo: {
      getAttachmentBlob: async function (id, options) {
        reads.push({ id: id, options: options || null });
        if (id === 5) return { id: 5, name: 'report.pdf', mimeType: 'application/pdf', kind: 'file', textContent: 'Quarterly numbers', inlineText: 'Quarterly numbers', dataUrl: options && options.bytes === false ? '' : PDF_DATA_URL_FOR_TEST };
        if (id === 6) return { id: 6, name: 'photo.png', mimeType: 'image/png', kind: 'file', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' };
        return null;
      }
    }
  };
  const built = await agentNsForTest.contextBuilder.build([
    { id: 1, role: 'user', content: 'What does the report say?', chips: [
      { type: 'file', label: 'report.pdf', refId: 5 },
      { type: 'image', label: 'photo.png', refId: 6 }
    ] }
  ], {});
  assert.deepStrictEqual(reads.find(function (r) { return r.id === 5; }).options, { bytes: false });
  assert.strictEqual(reads.find(function (r) { return r.id === 6; }).options, null);
  const sent = JSON.stringify(built);
  assert.ok(sent.indexOf('Quarterly numbers') !== -1, 'the PDF\'s text is still sent');
  assert.ok(sent.indexOf('application/pdf;base64') === -1, 'its file is not');
  assert.ok(sent.indexOf('data:image/png;base64') !== -1, 'the image still is');
});

function renderStubForTest(numPages) {
  const calls = [];
  globalThis.ABChatOffscreen = {
    fileViewRender: {
      scaleImage: async function () { return { dataUrl: JPEG_FOR_TEST, width: 1, height: 1 }; },
      renderPdf: async function (bytes, options) {
        calls.push({ bytes: Buffer.from(bytes).toString('latin1') });
        const plan = fileRules.planPages(numPages, options.pages);
        const refusal = options.reserve(plan);
        if (refusal) return { error: refusal, numPages: numPages };
        return { numPages: numPages, plan: plan, pictures: plan.shown.map(function (p) { return { pages: [p], sheet: false, dataUrl: JPEG_FOR_TEST }; }), blank: [], failed: [] };
      }
    }
  };
  return calls;
}

test('view_file draws an attached PDF from its stored file, and says how to fix one stored as text', async function () {
  const draws = renderStubForTest(2);
  globalThis.ABChatShared = {
    panelDataRepo: {
      getAttachmentBlob: async function (id) {
        if (id === 8) return { id: 8, name: 'report.pdf', mimeType: 'application/pdf', kind: 'file', textContent: 'text', dataUrl: PDF_DATA_URL_FOR_TEST };
        if (id === 3) return { id: 3, name: 'old.pdf', mimeType: 'application/pdf', kind: 'file', textContent: 'text', dataUrl: '' };
        return null;
      }
    }
  };
  const shown = await agentNsForTest.executeTool('view_file', { blob_id: 8 }, { iteration: 1, viewBudget: fileRules.createBudget() });
  assert.strictEqual(shown.ok, true);
  assert.strictEqual(shown.kind, 'pdf');
  assert.strictEqual(shown._viewImages.length, 2);
  assert.strictEqual(draws[0].bytes, '%PDF-1.4 test', 'the stored file is what is drawn');
  const old = await agentNsForTest.executeTool('view_file', { blob_id: 3 }, { iteration: 1, viewBudget: fileRules.createBudget() });
  assert.strictEqual(old.ok, false);
  assert.match(old.error, /^old\.pdf keeps only the text/);
  assert.match(old.error, /attach it again/);
});
