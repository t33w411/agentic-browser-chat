// Files past the 64 MiB a Chrome extension message may carry, with the real extension. A file
// crosses a message as base64, 4/3 of its size, so anything over about 48 MB used to be lost: the
// agent's own file could not be saved, an edited Word file could not come back from the worker,
// and a saved one could not be read back for a download.
//
// In the offscreen document, where the agent loop runs, the suite builds a 49 MiB Word file (two
// paragraphs and an incompressible stored part), saves it through the repo proxy, and changes it
// with edit_document, which runs in the worker and sends the new file back. The result is saved
// as the agent loop saves a file, and read back through the proxy. Then Chrome prints a PDF of six
// photos, over the size at which the page and the PDF go as transfers. Last, the chat is seeded
// with a link to the edited file, and the panel's link is clicked with a real mouse event: the
// file has to land on disk whole, byte for byte.
//
// eval is given the Word file, which it takes as its text alone (the sandbox cannot read a Word
// file), then two 20 MB pictures, 40 MB of files that are over 50 million characters as JSON, and
// last three, 60 MB, which it refuses.
//
// Checked against copies of the extension. With the proxy sending the write in one message, the
// save fails with "Message exceeded maximum allowed size of 64MiB" and every check after it
// fails. With the worker answering edit_document in one message, the edit fails the same way, and
// with the worker answering a read with the whole row, the read back fails the same way. The panel
// still downloads from a data: URL; at 68 million characters that works in Chrome, so only the
// read behind it had to change. With eval leaving out only an attached PDF's file and counting its
// budget on the JSON, and edit_document's size taken from the base64 length, the size check and
// the two eval checks that pass a file fail; the 60 MB refusal passes there too.
//
// Set ABCHAT_TEST_SHOTS to a folder to save a screenshot of the chat after the download.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const FILLER_BYTES = 49 * 1024 * 1024;
const LIMIT_CHARS = 64 * 1024 * 1024;
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export async function run({ extPath, urls }) {
  const pageUrl = urls.qa;
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1400,1000' });
  const { chrome } = ext;
  const downloadDir = mkdtempSync(join(tmpdir(), 'abchat-large-downloads-'));
  try {
    const worker = await prepareExtension(ext);
    await chrome.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: downloadDir, eventsEnabled: true });
    await chrome.evaluate(worker, `new Promise((r) => chrome.storage.local.set({ abchatPdfPrintMode: 'chrome' }, r))`);
    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);

    // ---- A 49 MiB Word file, saved, edited and saved again, in the offscreen document ----
    const made = await chrome.evaluate(offscreen, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const transfer = ABChatShared.byteTransfer;
      // Which fields went as transfers, each way.
      const packed = [];
      const unpacked = [];
      const pack = transfer.packFields;
      transfer.packFields = async function () { const out = await pack.apply(this, arguments); packed.push(Object.keys((out && out.__transfers) || {}).join(',')); return out; };
      const unpack = transfer.unpackFields;
      transfer.unpackFields = function (message) { unpacked.push(Object.keys((message && message.__transfers) || {}).join(',')); return unpack.apply(this, arguments); };
      const hex = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map((b) => b.toString(16).padStart(2, '0')).join('');
      const bytesOf = (dataUrl) => { const bin = atob(dataUrl.slice(dataUrl.indexOf(',') + 1)); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };

      const filler = new Uint8Array(${FILLER_BYTES});
      for (let o = 0; o < filler.length; o += 65536) crypto.getRandomValues(filler.subarray(o, o + 65536));
      const zip = new JSZip();
      zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="bin" ContentType="application/octet-stream"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      zip.file('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>');
      zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Hello from a large file.</w:t></w:r></w:p><w:p><w:r><w:t>The rest of its size is a stored part.</w:t></w:r></w:p></w:body></w:document>');
      zip.file('word/media/filler.bin', filler, { binary: true });
      const sourceBase64 = await zip.generateAsync({ type: 'base64', compression: 'STORE' });
      const sourceUrl = 'data:${DOCX_MIME};base64,' + sourceBase64;
      let started = performance.now();
      const source = await repo.createAttachmentBlob({ name: 'large.docx', kind: 'file', mimeType: '${DOCX_MIME}', dataUrl: sourceUrl, size: Math.floor(sourceBase64.length * 3 / 4), textContent: 'Hello from a large file.' });
      const saveMs = Math.round(performance.now() - started);
      const sourceSha = await hex(bytesOf(sourceUrl));

      started = performance.now();
      const edited = await ABChatAgent.executeTool('edit_document', { ref_id: source.id, edits: [{ op: 'replace_text', id: 'p1', find: 'Hello', replace: 'Goodbye' }] }, {});
      const editMs = Math.round(performance.now() - started);
      if (!edited.ok) return { error: 'edit_document: ' + edited.error, packed, unpacked, sourceId: source.id, sourceUrlChars: sourceUrl.length };
      const editedZip = await JSZip.loadAsync(bytesOf(edited.dataUrl));
      const editedXml = await editedZip.file('word/document.xml').async('string');
      const editedFiller = await editedZip.file('word/media/filler.bin').async('uint8array');
      // Saved as the agent loop saves a file it made.
      const saved = await repo.createAttachmentBlob({ name: edited.filename, kind: 'generated_document', mimeType: edited.mimeType, dataUrl: edited.dataUrl, size: Number(edited.size) || edited.dataUrl.length });
      started = performance.now();
      const back = await repo.getAttachmentBlob(saved.id);
      const readMs = Math.round(performance.now() - started);

      // ---- eval: a Word file goes as its text, and the budget counts file bytes ----
      started = performance.now();
      const evalDocx = await ABChatAgent.executeTool('eval', { code: 'return { chars: blobs[0].dataUrl.length, text: blobs[0].text, size: blobs[0].size };', blob_ids: [source.id] }, { iteration: 1 });
      const evalDocxMs = Math.round(performance.now() - started);
      const pictureIds = [];
      for (let n = 0; n < 3; n++) {
        const picture = new Uint8Array(20 * 1024 * 1024 - 4096);
        for (let o = 0; o < picture.length; o += 65536) crypto.getRandomValues(picture.subarray(o, o + 65536));
        picture.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
        let binary = '';
        for (let o = 0; o < picture.length; o += 0x8000) binary += String.fromCharCode.apply(null, picture.subarray(o, o + 0x8000));
        const url = 'data:image/png;base64,' + btoa(binary);
        pictureIds.push((await repo.createAttachmentBlob({ name: 'large-' + (n + 1) + '.png', kind: 'image', mimeType: 'image/png', dataUrl: url, size: picture.length })).id);
      }
      started = performance.now();
      const evalPictures = await ABChatAgent.executeTool('eval', { code: 'return blobs.map((b) => ({ chars: b.dataUrl.length, head: b.dataUrl.slice(0, 30) }));', blob_ids: pictureIds.slice(0, 2) }, { iteration: 1 });
      const evalPicturesMs = Math.round(performance.now() - started);
      const evalTooMuch = await ABChatAgent.executeTool('eval', { code: 'return blobs.length;', blob_ids: pictureIds }, { iteration: 1 });

      // ---- A PDF of six photos, printed by Chrome ----
      const photoIds = [];
      for (let n = 0; n < 6; n++) {
        const canvas = document.createElement('canvas');
        canvas.width = 1600;
        canvas.height = 1200;
        const draw = canvas.getContext('2d');
        const pixels = draw.createImageData(1600, 1200);
        for (let o = 0; o < pixels.data.length; o += 65536) crypto.getRandomValues(pixels.data.subarray(o, Math.min(o + 65536, pixels.data.length)));
        for (let p = 3; p < pixels.data.length; p += 4) pixels.data[p] = 255;
        draw.putImageData(pixels, 0, 0);
        draw.fillStyle = '#dc2626';
        draw.fillRect(0, 0, 1600, 160);
        const url = canvas.toDataURL('image/jpeg', 0.92);
        photoIds.push((await repo.createAttachmentBlob({ name: 'photo-' + (n + 1) + '.jpg', kind: 'image', mimeType: 'image/jpeg', dataUrl: url, size: Math.floor(url.length * 3 / 4) })).id);
      }
      const blocks = [{ type: 'title', text: 'Six photos' }];
      photoIds.forEach((id) => blocks.push({ type: 'image', blob_id: id }));
      started = performance.now();
      const pdf = await ABChatAgent.executeTool('create_document', { format: 'pdf', filename: 'photos', blocks: blocks }, {});
      const printMs = Math.round(performance.now() - started);
      const pdfHead = pdf.ok ? new TextDecoder().decode(bytesOf(pdf.dataUrl).slice(0, 5)) : '';

      return {
        saveMs, editMs, readMs, printMs,
        sourceId: source.id, sourceUrlChars: sourceUrl.length, sourceSha, sourceReplyHasFile: !!source.dataUrl,
        edited: { ok: edited.ok, filename: edited.filename, chars: edited.dataUrl.length, size: edited.size, goodbye: editedXml.indexOf('Goodbye from a large file.') !== -1, fillerWhole: editedFiller.length === filler.length && editedFiller[12345] === filler[12345] && editedFiller[filler.length - 1] === filler[filler.length - 1] },
        editedSha: await hex(bytesOf(edited.dataUrl)),
        // The decoded length: edit_document's own size is worked out from the base64 length and
        // can be a byte or two over.
        editedBytes: bytesOf(edited.dataUrl).length,
        savedId: saved.id, readBackWhole: back.dataUrl === edited.dataUrl,
        pdf: { ok: pdf.ok, error: pdf.error, builtIn: /built-in PDF writer/.test(pdf.note || ''), size: pdf.ok ? bytesOf(pdf.dataUrl).length : 0, head: pdfHead },
        editedSize: edited.size,
        evalDocx: { ok: evalDocx.ok, error: evalDocx.error, result: evalDocx.result, ms: evalDocxMs },
        evalPictures: { ok: evalPictures.ok, error: evalPictures.error, result: evalPictures.result, ms: evalPicturesMs },
        evalTooMuch: { ok: evalTooMuch.ok, error: evalTooMuch.error },
        packed, unpacked
      };
    })()`);
    if (!made || made.error) throw new Error('the offscreen steps failed: ' + JSON.stringify(made).slice(0, 600));
    console.log('info extension/largeFiles                 save ' + made.saveMs + ' ms, edit ' + made.editMs + ' ms, read back ' + made.readMs + ' ms, print ' + made.printMs + ' ms; edited file '
      + made.edited.chars + ' characters, PDF ' + made.pdf.size + ' bytes; eval of the Word file ' + made.evalDocx.ms + ' ms, of 40 MB of pictures ' + made.evalPictures.ms + ' ms');

    check('the 49 MiB Word file is past what one message may carry', made.sourceUrlChars > LIMIT_CHARS, made.sourceUrlChars);
    const stored = await chrome.evaluate(worker, `(async () => {
      const row = await ABChatShared.panelDataRepo.getAttachmentBlob(${Number(made.sourceId)});
      const bin = atob(row.dataUrl.slice(row.dataUrl.indexOf(',') + 1));
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const sha = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).map((b) => b.toString(16).padStart(2, '0')).join('');
      return { chars: row.dataUrl.length, sha, text: row.textContent };
    })()`);
    check('the worker stored it whole, byte for byte', stored.chars === made.sourceUrlChars && stored.sha === made.sourceSha && stored.text === 'Hello from a large file.', stored);
    check('the save went as a transfer and its answer left the file out', made.packed[0] === 'dataUrl' && made.sourceReplyHasFile === false, made.packed);
    check('edit_document changed the first paragraph and kept the rest of the file', made.edited.ok && made.edited.goodbye && made.edited.fillerWhole, made.edited);
    check('the edited file is past what one message may carry, and came back as a transfer', made.edited.chars > LIMIT_CHARS && made.unpacked.includes('dataUrl'), { chars: made.edited.chars, unpacked: made.unpacked });
    check('saved as the agent loop saves it, it reads back whole through the proxy', made.readBackWhole === true, made.readBackWhole);
    check('edit_document reports the edited file\'s size in bytes, exactly', made.editedSize === made.editedBytes, { reported: made.editedSize, actual: made.editedBytes });
    check('eval takes the 49 MiB Word file as its text, without the file', made.evalDocx.ok && made.evalDocx.result.chars === 0 && made.evalDocx.result.text === 'Hello from a large file.' && made.evalDocx.result.size > 49 * 1024 * 1024, made.evalDocx);
    check('eval takes 40 MB of pictures whole, which as JSON is over 50 million characters', made.evalPictures.ok && Array.isArray(made.evalPictures.result)
      && made.evalPictures.result.every((p) => p.chars > 27 * 1000 * 1000 && p.head === 'data:image/png;base64,iVBORw0K'), made.evalPictures);
    check('eval refuses 60 MB of pictures, counted in bytes', made.evalTooMuch.ok === false && /^blob_ids too large: 60\.0 MB of files and text \(max 50 MB\)/.test(made.evalTooMuch.error || ''), made.evalTooMuch);
    check('Chrome printed the photos, not the built-in writer', made.pdf.ok && !made.pdf.builtIn && made.pdf.head === '%PDF-', made.pdf);
    check('the printed page and the PDF each went as a transfer', made.packed.includes('html') && made.unpacked.includes('base64') && made.pdf.size > 4 * 1024 * 1024,
      { packed: made.packed, unpacked: made.unpacked, pdfSize: made.pdf.size });

    // ---- The panel downloads the edited file from its link ----
    const chatId = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const chat = await repo.createChat({ title: 'Large file', type: 'chat' });
      const add = (m, touch) => repo.createMessage(chat.id, m, { touchChat: !!touch });
      await add({ role: 'user', content: 'Change Hello to Goodbye', md: 'Change Hello to Goodbye' });
      await add({ role: 'assistant', content: 'Done: [${made.edited.filename}](#abchat-docblob-${made.savedId}).', md: 'Done: [${made.edited.filename}](#abchat-docblob-${made.savedId}).' }, true);
      return chat.id;
    })()`);
    const page = await openPage(ext, pageUrl);
    await chrome.send('Page.enable', {}, page);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const ctx = ext.isolatedContextId(page);
    const inPanel = (body) => chrome.evaluate(page, `(async () => { const shadowHost = document.getElementById('abchat-panel-shadow-host'); const root = shadowHost && shadowHost.shadowRoot; if (!root) return { noPanel: true }; ${body} })()`, ctx);
    await chrome.evaluate(page, `(() => {
      const toast = ABChatContent.ui.toast;
      const show = toast.show;
      window.__abchatToasts = [];
      toast.show = function (message) { window.__abchatToasts.push(String(message)); return show.apply(this, arguments); };
      return true;
    })()`, ctx);
    await checkSoon('the chat opened', () => inPanel(`const item = root.querySelector('[data-action="select-chat"][data-chat-id="${chatId}"]'); if (!item) return { noItem: true }; item.click(); return { clicked: true };`), (o) => o && o.clicked);
    const spot = await waitUntil(async () => inPanel(`const a = Array.from(root.querySelectorAll('#chat-messages-content a.generated-document-link')).find((l) => l.textContent.trim() === ${JSON.stringify(made.edited.filename)}); if (!a) return null; a.scrollIntoView({ block: 'center' }); const r = a.getBoundingClientRect(); const x = r.left + Math.min(r.width / 2, 30); const y = r.top + r.height / 2; const hit = root.elementFromPoint(x, y); return { x, y, hit: !!hit && (hit === a || a.contains(hit)) };`), (v) => v && v.hit, { timeout: 10000 });
    check('the edited file\'s link is drawn', !!spot && spot.hit, spot);
    const hashBefore = await chrome.evaluate(page, 'location.href');
    if (spot && spot.hit) {
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x, y: spot.y }, page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: spot.x, y: spot.y, button: 'left', clickCount: 1 }, page);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: spot.x, y: spot.y, button: 'left', clickCount: 1 }, page);
    }
    const downloads = () => {
      const begun = chrome.events.filter((e) => e.method === 'Browser.downloadWillBegin' && e.params.suggestedFilename === made.edited.filename).map((e) => e.params.guid);
      const ended = chrome.events.filter((e) => e.method === 'Browser.downloadProgress' && begun.includes(e.params.guid) && (e.params.state === 'completed' || e.params.state === 'canceled'));
      return { begun: begun.length, ended: ended.map((e) => ({ guid: e.params.guid, state: e.params.state })) };
    };
    const done = await checkSoon('clicking the link downloads the edited file', downloads, (d) => d.ended.length === 1 && d.ended[0].state === 'completed', { timeout: 60000 });
    if (done.ended.length === 1 && done.ended[0].state === 'completed') {
      const onDisk = join(downloadDir, done.ended[0].guid);
      const size = await waitUntil(() => { try { return statSync(onDisk).size; } catch (errStat) { return 0; } }, (n) => n === made.editedBytes, { timeout: 10000 });
      const sha = size === made.editedBytes ? createHash('sha256').update(readFileSync(onDisk)).digest('hex') : '';
      check('it arrived whole, byte for byte', sha === made.editedSha, { size, expected: made.editedBytes, sha: sha.slice(0, 16), expectedSha: made.editedSha.slice(0, 16) });
    }
    const toasts = await chrome.evaluate(page, 'window.__abchatToasts.slice()', ctx);
    check('no notice said the file could not be read', toasts.length === 0, toasts);
    check('the click did not change the page\'s address', (await chrome.evaluate(page, 'location.href')) === hashBefore);
    if (shotsDir) {
      const shot = await chrome.send('Page.captureScreenshot', { format: 'png' }, page);
      if (shot.result && shot.result.data) writeFileSync(join(shotsDir, 'large-file-link.png'), Buffer.from(shot.result.data, 'base64'));
    }
  } finally {
    await chrome.close();
    rmSync(downloadDir, { recursive: true, force: true });
  }
  return checks;
}
