// An attached PDF keeps the file, in the real extension. A PDF uploaded through the composer's file
// input is stored with its bytes beside its text, view_file in the offscreen document draws its two
// pages from them, and eval's blobs get its text only. Then a text-only copy of the same file, as
// one attached before this change was stored, is put in its place: attaching the file again writes
// a new row with the bytes and the older copy's text, so nothing was parsed again.
//
// Checked against copies of the extension. With PDF bytes not kept, the row has no file, view_file
// refuses it, and 5 checks fail from the second on. With only the worker's text-copy branch taken
// out, the re-attached file reuses the text-only row and the two checks after it fail. With the
// panel sending the upload as one array of numbers, as it did before transfers, the 30 MB upload
// fails with "Message exceeded maximum allowed size of 64MiB" and the three checks after it fail.
// With the right-click size taken as 0.75 of the data URL, the last check fails: 9,385 bytes
// recorded for a 9,367-byte PNG.
//
// A 30 MB PDF then goes the same way, past the size where an upload failed when the panel sent the
// file as one message, and view_file reads it back in slices. Last, the worker hands the offscreen
// document a transfer the size of a 30 MB scan, the way a transcription job gets its PDF.
//
// Last, an image added with right-click must record the stored PNG's exact byte count. It used to
// record 0.75 of the whole data URL, 16 to 18 bytes too many.
//
// Set ABCHAT_TEST_SHOTS to a folder to save the pages the model would see.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { waitUntil } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';
import { openPage, panelHelpers, prepareExtension, togglePanel, waitForPanelReady } from '../lib/panelPage.mjs';

const OLDER_TEXT = 'Text kept from the older copy of this file.';

export async function run({ extPath, urls }) {
  const shotsDir = process.env.ABCHAT_TEST_SHOTS || '';
  const pageUrl = urls.qa;
  const { checks, check, checkSoon } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1280,900' });
  const { chrome } = ext;
  try {
    const worker = await prepareExtension(ext);
    const page = await openPage(ext, pageUrl);
    await togglePanel(ext, pageUrl);
    await waitForPanelReady(ext, page);
    const { inPanel } = panelHelpers(ext, page);

    // The page is on the test server, so the panel can fetch the fixture and hand it to the real
    // file input, as a user picking it would.
    const upload = () => inPanel(`const bytes = await (await fetch('/media/attached.pdf')).arrayBuffer(); const input = root.getElementById('chat-file-input'); const dt = new DataTransfer(); dt.items.add(new File([bytes], 'attached.pdf', { type: 'application/pdf' })); input.files = dt.files; input.dispatchEvent(new Event('change', { bubbles: true })); return bytes.byteLength;`);
    const pdfChip = () => inPanel(`const chips = Array.from(root.querySelectorAll('.input-chips-row .ic[data-attach-type="file"]')); const c = chips[0]; return { count: chips.length, status: c ? (c.dataset.attachStatus || '') : 'none', refId: c ? Number(c.dataset.attachRefId || 0) : 0 };`);
    const settled = (x) => x.count === 1 && x.status !== 'loading' && x.status !== 'error' && x.refId > 0;
    const removeChips = async () => {
      await inPanel(`root.querySelectorAll('.input-chips-row .ic-remove').forEach((x) => x.click()); return 1;`);
      return waitUntil(pdfChip, (x) => x.count === 0, { timeout: 8000 });
    };
    const row = (id) => chrome.evaluate(worker, `(async () => {
      const r = await ABChatShared.panelDataRepo.getAttachmentBlob(${Number(id)});
      return r ? { id: r.id, name: r.name, mimeType: r.mimeType, kind: r.kind, size: r.size, contentHash: r.contentHash, text: String(r.textContent || ''), bytes: String(r.dataUrl || '').slice(0, 28) } : null;
    })()`);

    const size = await upload();
    const first = await checkSoon('a PDF uploaded through the file input becomes a chip', pdfChip, settled, { timeout: 20000 });
    const stored = await row(first.refId);
    check('its row keeps the PDF itself beside its text', !!stored && stored.bytes === 'data:application/pdf;base64,' && /Quarterly report: sales by region/.test(stored.text) && !!stored.contentHash,
      stored && Object.assign({}, stored, { text: stored.text.slice(0, 80) }));

    const offscreenReady = await chrome.evaluate(worker, 'ensureOffscreenDocumentForServiceWorker()');
    const offscreenTarget = offscreenReady === true
      && (await chrome.send('Target.getTargets')).result.targetInfos.find((t) => t.url.indexOf(ext.extId) !== -1 && t.url.endsWith('/offscreen/offscreen.html'));
    check('the offscreen document is open', !!offscreenTarget, offscreenReady);
    const offscreen = await chrome.attach(offscreenTarget.targetId);

    const viewed = await chrome.evaluate(offscreen, `(async () => {
      const result = await ABChatAgent.executeTool('view_file', { blob_id: ${first.refId} }, { iteration: 1, viewBudget: ABChatAgent.fileViewRules.createBudget() });
      const pictures = [];
      for (const picture of result._viewImages || []) {
        const bitmap = await createImageBitmap(await (await fetch(picture.dataUrl)).blob());
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        // The red bar on page 1 sits at x 72-172 and y 192-492 of a 612 x 792 page.
        const red = Array.from(canvas.getContext('2d').getImageData(Math.floor(bitmap.width * 120 / 612), Math.floor(bitmap.height * 400 / 792), 1, 1).data.slice(0, 3));
        pictures.push({ label: picture.label, width: bitmap.width, height: bitmap.height, red, url: picture.dataUrl });
      }
      const copy = Object.assign({}, result);
      delete copy._viewImages;
      return { result: copy, pictures };
    })()`);
    (viewed.pictures || []).forEach((p, i) => {
      if (shotsDir) writeFileSync(join(shotsDir, 'attached-pdf-page-' + (i + 1) + '.jpg'), Buffer.from(p.url.split('base64,')[1], 'base64'));
    });
    const firstPage = (viewed.pictures || [])[0];
    check('view_file draws both pages of the attached PDF, full size', viewed.result.ok === true && viewed.result.kind === 'pdf' && viewed.result.pages === 2 && (viewed.pictures || []).length === 2,
      { result: viewed.result, pictures: (viewed.pictures || []).map((p) => [p.label, p.width, p.height]) });
    check('the first page shows its red bar, so the stored file is what was drawn', !!firstPage && firstPage.red[0] > 170 && firstPage.red[1] < 90 && firstPage.red[2] < 90, firstPage && firstPage.red);

    const evaluated = await chrome.evaluate(offscreen, `(async () => {
      const result = await ABChatAgent.executeTool('eval', { code: 'return { dataUrl: blobs[0].dataUrl, text: blobs[0].text.slice(0, 40) };', blob_ids: [${first.refId}] }, { iteration: 1 });
      return result;
    })()`);
    const evalValue = evaluated && evaluated.result;
    check('eval gets the attached PDF\'s text and not its file', !!evalValue && evalValue.dataUrl === '' && /Quarterly report/.test(evalValue.text || ''), evaluated);

    // The same file stored as text only, as a PDF attached before this change was. Its text is
    // marked so the next row shows where its text came from.
    await removeChips();
    const older = await chrome.evaluate(worker, `(async () => {
      const repo = ABChatShared.panelDataRepo;
      const kept = await repo.getAttachmentBlob(${first.refId});
      if (kept) await repo.deleteAttachmentBlob(${first.refId});
      const created = await repo.createAttachmentBlob({ name: 'attached.pdf', kind: 'file', mimeType: 'application/pdf', size: ${Number(size) || 0}, textContent: ${JSON.stringify(OLDER_TEXT)}, inlineText: ${JSON.stringify(OLDER_TEXT)}, contentHash: ${JSON.stringify(stored ? stored.contentHash : '')}, dataUrl: '' });
      return created.id;
    })()`);
    await upload();
    const again = await checkSoon('attaching the same file again gives a chip', pdfChip, settled, { timeout: 20000 });
    const copied = await row(again.refId);
    check('it gets a new row, not the text-only one', again.refId !== older && again.refId > 0, { older, again });
    check('the new row has the file and the older copy\'s text, so nothing was parsed again', !!copied && copied.bytes === 'data:application/pdf;base64,' && copied.text === OLDER_TEXT,
      copied && Object.assign({}, copied, { text: copied.text.slice(0, 80) }));

    // A 30 MB PDF, past the size where an upload used to fail: the panel sent the file as an array
    // of numbers, and Chrome refuses a message over 64 MiB. Built in the page: one page with text
    // and a red bar, and an unused stream object that makes up the size.
    await removeChips();
    const bigSize = await inPanel(`
      const enc = new TextEncoder();
      const parts = [];
      let length = 0;
      const offsets = [];
      const add = (u8) => { parts.push(u8); length += u8.length; };
      const text = (t) => add(enc.encode(t));
      const object = (n, body) => { offsets[n] = length; text(n + ' 0 obj\\n' + body + '\\nendobj\\n'); };
      text('%PDF-1.4\\n');
      object(1, '<< /Type /Catalog /Pages 2 0 R >>');
      object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
      object(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>');
      // Over 48 characters of text, so the parse finds a text layer and starts no transcription.
      const content = 'BT /F1 20 Tf 72 700 Td (A large file of thirty megabytes, with one page of text) Tj ET BT /F1 14 Tf 72 670 Td (The rest of its size is an unused stream that only makes the file bigger.) Tj ET 0.86 0.15 0.15 rg 72 300 100 300 re f';
      object(4, '<< /Length ' + content.length + ' >>\\nstream\\n' + content + '\\nendstream');
      object(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
      const filler = new Uint8Array(30 * 1024 * 1024);
      for (let i = 0; i < filler.length; i++) filler[i] = (i * 131 + 17) & 255;
      offsets[6] = length;
      text('6 0 obj\\n<< /Length ' + filler.length + ' >>\\nstream\\n');
      add(filler);
      text('\\nendstream\\nendobj\\n');
      const xref = length;
      let table = 'xref\\n0 7\\n0000000000 65535 f \\n';
      for (let n = 1; n <= 6; n++) table += String(offsets[n]).padStart(10, '0') + ' 00000 n \\n';
      text(table + 'trailer\\n<< /Size 7 /Root 1 0 R >>\\nstartxref\\n' + xref + '\\n%%EOF\\n');
      const file = new File(parts, 'large.pdf', { type: 'application/pdf' });
      const input = root.getElementById('chat-file-input');
      const dt = new DataTransfer();
      dt.items.add(file);
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return file.size;
    `);
    const bigChipState = () => inPanel(`const c = root.querySelector('.input-chips-row .ic[data-attach-type="file"]'); return c ? { status: c.dataset.attachStatus || '', refId: Number(c.dataset.attachRefId || 0), error: c.getAttribute('title') || c.textContent.trim().slice(0, 200) } : { status: 'none' };`);
    const big = await checkSoon('a 30 MB PDF attaches through the file input', bigChipState, (x) => x.status !== 'loading' && x.status !== 'none' && x.status !== 'error' && x.refId > 0, { timeout: 90000 });
    const bigRow = await chrome.evaluate(worker, `(async () => {
      const r = await ABChatShared.panelDataRepo.getAttachmentBlob(${Number(big.refId) || 0}, { bytes: false });
      return r ? { size: r.size, hasBytes: r.hasBytes, dataUrlLength: r.dataUrlLength, text: String(r.textContent || '').slice(0, 120) } : null;
    })()`);
    const expectedLength = 'data:application/pdf;base64,'.length + Math.ceil(bigSize / 3) * 4;
    check('its row holds the whole file and its text', !!bigRow && bigRow.hasBytes === true && bigRow.dataUrlLength === expectedLength && /thirty megabytes/.test(bigRow.text),
      { bigSize, expectedLength, bigRow });
    const bigView = await chrome.evaluate(offscreen, `(async () => {
      const started = performance.now();
      const result = await ABChatAgent.executeTool('view_file', { blob_id: ${Number(big.refId) || 0} }, { iteration: 1, viewBudget: ABChatAgent.fileViewRules.createBudget() });
      const picture = (result._viewImages || [])[0];
      let red = null;
      if (picture) {
        const bitmap = await createImageBitmap(await (await fetch(picture.dataUrl)).blob());
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        red = Array.from(canvas.getContext('2d').getImageData(Math.floor(bitmap.width * 120 / 612), Math.floor(bitmap.height * 400 / 792), 1, 1).data.slice(0, 3));
      }
      return { ok: result.ok, error: result.error, pages: result.pages, red, ms: Math.round(performance.now() - started), url: picture ? picture.dataUrl : '' };
    })()`);
    if (shotsDir && bigView.url) writeFileSync(join(shotsDir, 'large-pdf-page-1.jpg'), Buffer.from(bigView.url.split('base64,')[1], 'base64'));
    check('view_file reads the 30 MB file back in slices and draws its page', bigView.ok === true && bigView.pages === 1 && !!bigView.red && bigView.red[0] > 170 && bigView.red[1] < 90,
      { ok: bigView.ok, error: bigView.error, pages: bigView.pages, red: bigView.red, ms: bigView.ms });

    // A scanned PDF goes to the transcription job in the offscreen document the same way, from the
    // worker. 40 million characters is the base64 of a 30 MB file.
    const sentToOffscreen = await chrome.evaluate(worker, `(async () => {
      try {
        return await byteTransferForServiceWorker.send('A'.repeat(40 * 1024 * 1024), { to: 'offscreen', sendMessage: sendOffscreenMessageForServiceWorker });
      } catch (err) { return 'failed: ' + err.message; }
    })()`);
    const receivedOffscreen = await chrome.evaluate(offscreen, `(() => { const r = ABChatShared.byteTransfer.receiverFor('offscreen'); const whole = r ? r.take(${JSON.stringify(String(sentToOffscreen))}) : null; return whole === null ? null : whole.length; })()`);
    check('the offscreen document receives a 40-million-character transfer from the worker whole', receivedOffscreen === 40 * 1024 * 1024, { sentToOffscreen, receivedOffscreen });

    // An image added with right-click (the context menu's action calls this relay) is drawn to a
    // canvas and stored as PNG. Its chip and its row give the PNG's byte count.
    await removeChips();
    await inPanel(`
      const img = document.createElement('img');
      img.src = '/media/tile-1.svg';
      document.body.appendChild(img);
      await new Promise((r) => { if (img.complete) r(); else { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); } });
      ABChatContent.ui.panelRuntime.addImageChipFromContextMenu(img.src);
      return img.naturalWidth;
    `);
    const imageChip = await checkSoon('a right-clicked image becomes a chip', () => inPanel(`const c = root.querySelector('.input-chips-row .ic[data-attach-type="image"]'); return c ? { status: c.dataset.attachStatus || '', refId: Number(c.dataset.attachRefId || 0), size: Number(c.dataset.attachSize || 0) } : { status: 'none' };`),
      (x) => x.status !== 'loading' && x.status !== 'none' && x.status !== 'error' && x.refId > 0, { timeout: 20000 });
    const imageRow = await chrome.evaluate(worker, `(async () => {
      const r = await ABChatShared.panelDataRepo.getAttachmentBlob(${Number(imageChip.refId) || 0});
      return r ? { size: r.size, bytes: atob(r.dataUrl.slice(r.dataUrl.indexOf(',') + 1)).length, head: r.dataUrl.slice(0, 22) } : null;
    })()`);
    check('its chip and its row give the stored image\'s exact byte count', !!imageRow && imageRow.head === 'data:image/png;base64,' && imageRow.size === imageRow.bytes && imageChip.size === imageRow.bytes,
      { chip: imageChip.size, row: imageRow });
  } finally {
    await chrome.close();
  }
  return checks;
}
