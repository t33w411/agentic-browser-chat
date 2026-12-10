// page_download: the rules in agent/pageDownloadRules.js, and the tool and its shared run in
// agent/toolExec.js, with the page's collector, the network, the worker and Chrome's download
// stubbed, since Node has no tab or downloads. The collector, the worker's chrome.downloads and the
// offscreen link download are covered by the browser suite tests/browser/extension/pageDownload.mjs.
//
// Checked against the code before this change, with this file and agent/pageDownloadRules.js
// added: every tool test fails there, since toolExec.js has no page_download and no
// ABChatAgent.pageDownload. The rules tests pass there only because the module is new.
//
// Two or more images are one zip with the permission too, since Chrome's "Ask where to save each
// file" shows a Save dialog per file. The delivery tests were run against the rules before that,
// which gave up to 10 separate files with the permission: "delivery: one image is a file, two or
// more are one zip" and "with the permission, three images are one zip" fail there.
//
// File names became slugs of the page's title for each image, repeated names gained the folder
// before them, and sizes under 1 MB read in KB. Replayed against the naming, zip name and size code
// before that, the eight tests that read a name or a size fail.

const test = require('node:test');
const assert = require('node:assert');

const sentForTest = [];
const chromeAnswersForTest = { downloadsPermission: { ok: true, state: 'allowed' }, downloadsSave: null };
globalThis.chrome = {
  runtime: {
    lastError: null,
    onMessage: { addListener: function () {} },
    sendMessage: function (messageForStub, callbackForStub) {
      sentForTest.push(messageForStub);
      let answer = chromeAnswersForTest[messageForStub && messageForStub.action];
      if (typeof answer === 'function') answer = answer(messageForStub);
      if (typeof callbackForStub === 'function') setTimeout(function () { callbackForStub(answer || { ok: true }); }, 0);
    }
  }
};

const viewRules = require('../agent/pageViewRules.js');
const rules = require('../agent/pageDownloadRules.js');
require('../agent/tools.js');
require('../agent/toolExec.js');
globalThis.JSZip = require('../lib/jszip.min.js');

const agentNs = globalThis.ABChatAgent;

// ---------------------------------------------------------------------------
// Image bytes
// ---------------------------------------------------------------------------

function pngBytes(width, height) {
  const b = new Uint8Array(40);
  b.set([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  b.set([(width >>> 24) & 255, (width >>> 16) & 255, (width >>> 8) & 255, width & 255], 16);
  b.set([(height >>> 24) & 255, (height >>> 16) & 255, (height >>> 8) & 255, height & 255], 20);
  return b;
}

// A JPEG with an APP0 block, then a start-of-frame marker holding the size.
function jpegBytes(width, height) {
  const b = new Uint8Array(60);
  b.set([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  b.set([0xFF, 0xC0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 3], 20);
  return b;
}

function gifBytes(width, height) {
  const b = new Uint8Array(30);
  b.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, width & 255, width >> 8, height & 255, height >> 8]);
  return b;
}

function webpBytes(width, height) {
  const b = new Uint8Array(40);
  b.set([0x52, 0x49, 0x46, 0x46, 32, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0]);
  const w = width - 1;
  const h = height - 1;
  b.set([w & 255, (w >> 8) & 255, (w >> 16) & 255, h & 255, (h >> 8) & 255, (h >> 16) & 255], 24);
  return b;
}

function avifBytes(width, height) {
  const b = new Uint8Array(64);
  b.set([0, 0, 0, 0x1C, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
  b.set([0, 0, 0, 0x14, 0x69, 0x73, 0x70, 0x65, 0, 0, 0, 0], 32);
  b.set([(width >>> 24) & 255, (width >>> 16) & 255, (width >>> 8) & 255, width & 255], 44);
  b.set([(height >>> 24) & 255, (height >>> 16) & 255, (height >>> 8) & 255, height & 255], 48);
  return b;
}

function bmpBytes(width, height) {
  const b = new Uint8Array(30);
  b.set([0x42, 0x4D]);
  b.set([width & 255, (width >> 8) & 255, 0, 0, height & 255, (height >> 8) & 255, 0, 0], 18);
  return b;
}

const textBytes = function (text) { return new TextEncoder().encode(text); };

// ---------------------------------------------------------------------------
// agent/pageDownloadRules.js
// ---------------------------------------------------------------------------

test('arguments: the whole page by default, a section or numbers, never both', function () {
  assert.deepStrictEqual(rules.parseArgs({}), { items: null, section: '', minSize: 0 });
  // Empty fields are read as absent, since they decide which form the call takes.
  assert.deepStrictEqual(rules.parseArgs({ section: '  ', items: [], min_size: '' }), { items: null, section: '', minSize: 0 });
  assert.deepStrictEqual(rules.parseArgs({ section: '  Photo   gallery ' }).section, 'Photo gallery');
  assert.deepStrictEqual(rules.parseArgs({ items: '1, 3-4' }).items, [1, 3, 4]);
  assert.strictEqual(rules.parseArgs({ min_size: 300 }).minSize, 300);
  assert.match(rules.parseArgs({ section: 'Gallery', items: [1] }).error, /not both/);
  assert.match(rules.parseArgs({ items: Array.from({ length: 25 }, function (_, i) { return i + 1; }) }).error, /up to 24/);
  assert.match(rules.parseArgs({ min_size: -1 }).error, /min_size/);
  assert.match(rules.parseArgs({ min_size: 1.5 }).error, /min_size/);
  assert.match(rules.parseArgs({ items: ['x'] }).error, /whole numbers/);
  assert.match(rules.parseArgs({ section: 'x'.repeat(121) }).error, /120 characters/);
});

test('a link counts as pointing at an image file by the end of its path only', function () {
  assert.strictEqual(rules.isDirectImageLink('https://cdn.test/photos/big.JPG?w=2000'), true);
  assert.strictEqual(rules.isDirectImageLink('https://cdn.test/a.webp'), true);
  assert.strictEqual(rules.isDirectImageLink('https://shop.test/product/42'), false);
  assert.strictEqual(rules.isDirectImageLink('https://shop.test/big.jpg.html'), false);
  assert.strictEqual(rules.isDirectImageLink('https://cdn.test/drawing.svg'), false);
  assert.strictEqual(rules.isDirectImageLink('javascript:alert(1)//.png'), false);
  assert.strictEqual(rules.isDirectImageLink(''), false);
});

test('a file is known by its bytes, with its size in pixels', function () {
  const cases = [
    [pngBytes(1200, 800), 'png', 1200, 800],
    [jpegBytes(4032, 3024), 'jpg', 4032, 3024],
    [gifBytes(320, 240), 'gif', 320, 240],
    [webpBytes(1600, 900), 'webp', 1600, 900],
    [avifBytes(2048, 1536), 'avif', 2048, 1536],
    [bmpBytes(64, 48), 'bmp', 64, 48]
  ];
  cases.forEach(function (entry) {
    const type = rules.sniffImageType(entry[0]);
    assert.strictEqual(type && type.ext, entry[1]);
    assert.deepStrictEqual(rules.imageSize(entry[0], type.ext), { width: entry[2], height: entry[3] }, entry[1]);
  });
  assert.strictEqual(rules.sniffImageType(textBytes('<!doctype html><html><body>Not here</body></html>')), null);
  assert.strictEqual(rules.sniffImageType(textBytes('MZ\u0090\u0000 this is a program, not a picture')), null);
  assert.strictEqual(rules.isSvg(textBytes('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>'), ''), true);
  assert.strictEqual(rules.isSvg(textBytes('plain'), 'image/svg+xml; charset=utf-8'), true);
  // A JPEG cut before its size marker has no size, rather than a wrong one.
  assert.strictEqual(rules.imageSize(jpegBytes(10, 10).slice(0, 24), 'jpg'), null);
});

test('file names are lowercase words joined by dashes, from the address, with the extension the bytes call for', function () {
  assert.strictEqual(rules.fileName('https://cdn.test/photos/Beach%20day.PNG?x=1', 'jpg', 1), 'beach-day.jpg');
  // The query is not part of the name, and any run of other characters is one dash.
  assert.strictEqual(rules.fileName('https://cdn.test/a:b?c*d.png', 'png', 2), 'a-b.png');
  assert.strictEqual(rules.fileName('https://cdn.test/a%3Ab%2A%22c%7Cd.png', 'png', 2), 'a-b-c-d.png');
  // Accents are dropped; a script with no Latin letters leaves nothing, so the number names it.
  assert.strictEqual(rules.fileName('https://cdn.test/r%C3%A9sum%C3%A9-%E5%86%99%E7%9C%9F.webp', 'webp', 3), 'resume.webp');
  assert.strictEqual(rules.fileName('https://cdn.test/%E5%86%99%E7%9C%9F.webp', 'webp', 3), 'image-3.webp');
  assert.strictEqual(rules.fileName('https://cdn.test/images/original.jpg', 'jpg', 4), 'original-4.jpg');
  assert.strictEqual(rules.fileName('https://cdn.test/', 'gif', 5), 'image-5.gif');
  assert.strictEqual(rules.fileName('', 'png', 6), 'image-6.png');
  assert.strictEqual(rules.fileName('https://cdn.test/CON.jpg', 'jpg', 7), 'image-con.jpg');
  assert.strictEqual(rules.fileName('https://cdn.test/..%2F..%2Fetc%2Fpasswd.png', 'png', 8), 'etc-passwd.png');
  assert.deepStrictEqual(rules.uniqueNames(['a.jpg', 'A.jpg', 'a.jpg', 'b.png']), ['a.jpg', 'A-2.jpg', 'a-3.jpg', 'b.png']);
  assert.strictEqual(rules.folderFor('https://www.example.com/gallery'), 'ABChat/www.example.com');
  assert.strictEqual(rules.folderFor('not a url'), 'ABChat/page');
  assert.strictEqual(rules.zipName('https://photos.test/trip', new Date(2026, 11, 10, 23, 30)), 'photos.test-images-2026-12-10.zip');
});

test('a title the page gives an image names its file, as a slug', function () {
  assert.strictEqual(rules.slug('He Can\u2019t Be Stopped'), 'he-cant-be-stopped');
  assert.strictEqual(rules.slug("Tom & Jerry's Caf\u00e9 \u2014 Part 2!"), 'tom-and-jerrys-cafe-part-2');
  assert.strictEqual(rules.slug('  ...  '), '');
  // Cut at a dash, never mid-word.
  const long = rules.slug('The quick brown fox jumps over the lazy dog while the band plays on and on');
  assert.ok(long.length <= rules.LIMITS.nameChars && !/-$/.test(long), long);
  assert.strictEqual(long, 'the-quick-brown-fox-jumps-over-the-lazy-dog-while-the-band');
  assert.strictEqual(rules.fileName('https://i.ytimg.com/vi/UiZvk0CbId4/hq720.jpg', 'avif', 1, "He Can't Be Stopped"), 'he-cant-be-stopped.avif');
  // A title that says nothing, or nothing in Latin letters, falls back to the address.
  assert.strictEqual(rules.fileName('https://cdn.test/p/blue-shirt.jpg', 'jpg', 2, 'Image'), 'blue-shirt.jpg');
  assert.strictEqual(rules.fileName('https://cdn.test/p/blue-shirt.jpg', 'jpg', 2, '\u5199\u771f'), 'blue-shirt.jpg');
});

test('names several images share get the folder before them, then a number', function () {
  // Every YouTube thumbnail is hq720.jpg, in a folder named for its video.
  const youtube = ['UiZvk0CbId4', 'Vt_CZ2Qus9I', 'fUFePz0A2bs'].map(function (id, i) {
    return { url: 'https://i.ytimg.com/vi/' + id + '/hq720.jpg?sqp=abc', ext: 'avif', n: i + 1, title: '' };
  });
  assert.deepStrictEqual(rules.fileNames(youtube), ['uizvk0cbid4-hq720.avif', 'vt-cz2qus9i-hq720.avif', 'fufepz0a2bs-hq720.avif']);
  // Titles win, and a title two images share is numbered.
  youtube[0].title = "He Can't Be Stopped";
  youtube[1].title = "He Can't Be Stopped";
  assert.deepStrictEqual(rules.fileNames(youtube), ['he-cant-be-stopped.avif', 'he-cant-be-stopped-2.avif', 'hq720.avif']);
  // The same name in the same folder gains nothing from the folder, so it is numbered.
  const sameFolder = [1, 2].map(function (n) { return { url: 'https://cdn.test/img/a.jpg?w=' + n, ext: 'jpg', n: n }; });
  assert.deepStrictEqual(rules.fileNames(sameFolder), ['a.jpg', 'a-2.jpg']);
});

test('sizes read in bytes, KB or MB, never "0 MB"', function () {
  assert.strictEqual(rules.sizeText(0), '0 bytes');
  assert.strictEqual(rules.sizeText(1), '1 byte');
  assert.strictEqual(rules.sizeText(900), '900 bytes');
  assert.strictEqual(rules.sizeText(40 * 1024), '40 KB');
  assert.strictEqual(rules.sizeText(1048575), '1023 KB');
  assert.strictEqual(rules.sizeText(1.5 * 1048576), '1.5 MB');
  assert.strictEqual(rules.sizeText(25.4 * 1048576), '25 MB');
});

test('delivery: one image is a file, two or more are one zip, with or without the permission', function () {
  // The permission is passed as before, and must not matter.
  [true, false].forEach(function (allowed) {
    assert.strictEqual(rules.planDelivery(1, allowed), 'files');
    assert.strictEqual(rules.planDelivery(2, allowed), 'zip');
    assert.strictEqual(rules.planDelivery(10, allowed), 'zip');
    assert.strictEqual(rules.planDelivery(100, allowed), 'zip');
  });
  assert.strictEqual(rules.planDelivery(0), 'files');
});

test('the larger linked file is tried first, and an image already planned is saved once', function () {
  const planned = rules.planFetches([
    { n: 1, url: 'https://cdn.test/t/1.jpg', link: 'https://cdn.test/full/1.jpg' },
    { n: 2, url: 'https://cdn.test/t/2.jpg', link: 'https://shop.test/product/2' },
    { n: 3, url: 'https://cdn.test/full/1.jpg' },
    { n: 4, dataUrl: 'data:image/png;base64,AAAA' },
    { n: 5 }
  ]);
  assert.deepStrictEqual(planned.tries.map(function (t) { return t.sources.map(function (s) { return s.from + ':' + (s.url || 'inline'); }); }), [
    ['link:https://cdn.test/full/1.jpg', 'image:https://cdn.test/t/1.jpg'],
    ['image:https://cdn.test/t/2.jpg'],
    ['image:inline']
  ]);
  assert.deepStrictEqual(planned.skipped, [
    { n: 3, reason: 'The same file as image 1.' },
    { n: 5, reason: 'It has no address to download it from.' }
  ]);
});

test('the result says what Chrome did with each file, and never claims a save it cannot see', function () {
  const saved = [{ n: 1, name: 'a.jpg', width: 800, height: 600, bytes: 2 * 1048576, from: 'link' }, { n: 2, name: 'b.png', width: 0, height: 0, bytes: 1000 }];
  const confirmed = rules.buildResult({ page: { url: 'https://x.test/', title: 'X' }, saved: saved, delivery: { as: 'files', allowed: true, folder: 'ABChat/x.test', states: [{ state: 'complete' }, { state: 'interrupted', error: 'USER_CANCELED' }] } });
  assert.strictEqual(confirmed.ok, true);
  assert.strictEqual(confirmed.saved, 1);
  assert.strictEqual(confirmed.confirmed, true);
  assert.strictEqual(confirmed.where, 'Downloads/ABChat/x.test');
  assert.deepStrictEqual(confirmed.items, [{ n: 1, file: 'a.jpg', size: '800 x 600', bytes: '2 MB', from: 'the larger image its link points to' }]);
  assert.deepStrictEqual(confirmed.skipped, [{ n: 2, reason: 'Chrome did not save it (USER_CANCELED).' }]);
  const none = rules.buildResult({ saved: saved, delivery: { as: 'files', allowed: true, states: [{ state: 'interrupted', error: 'USER_CANCELED' }, { state: 'interrupted', error: 'FILE_FAILED' }] } });
  assert.strictEqual(none.ok, false);
  assert.match(none.error, /did not save any/);
  const zipFailed = rules.buildResult({ saved: saved, delivery: { as: 'zip', allowed: true, zipName: 'z.zip', states: [{ state: 'interrupted', error: 'USER_CANCELED' }] } });
  assert.strictEqual(zipFailed.ok, false);
  const handed = rules.buildResult({ saved: saved, permission: 'declined', delivery: { as: 'zip', allowed: false, zipName: 'x.test-images-2026-12-10.zip' } });
  assert.strictEqual(handed.confirmed, false);
  assert.strictEqual(handed.where, 'the Downloads folder');
  assert.strictEqual(handed.file, 'x.test-images-2026-12-10.zip');
  assert.match(handed.note, /cannot see whether it saved/);
  assert.match(handed.note, /Settings, Downloads/);
  assert.match(rules.stepDetail(handed), /^Saved 2 images as x\.test-images-2026-12-10\.zip in the Downloads folder\. Chrome was handed the file/);
});

// ---------------------------------------------------------------------------
// The run in agent/toolExec.js
// ---------------------------------------------------------------------------

const PAGE_FOR_TEST = { url: 'https://photos.test/trip', title: 'Trip photos' };

// Serves addresses from a map: { url: { bytes, type, status } }. Records every request with its
// credentials setting.
function serveForTest(served) {
  const requests = [];
  globalThis.fetch = async function (urlForFetch, optionsForFetch) {
    const url = String(urlForFetch);
    if (url.indexOf('data:') === 0) {
      const comma = url.indexOf(',');
      return new Response(Buffer.from(url.slice(comma + 1), 'base64'), { headers: { 'content-type': url.slice(5, comma).split(';')[0] } });
    }
    requests.push({ url: url, credentials: optionsForFetch && optionsForFetch.credentials });
    const entry = served[url];
    if (!entry) return new Response('not found', { status: 404 });
    return new Response(entry.bytes, { status: entry.status || 200, headers: { 'content-type': entry.type || 'application/octet-stream', 'content-length': String(entry.bytes.length) } });
  };
  return requests;
}

function collectForTest(images, extra) {
  const calls = [];
  const collect = async function (argsForCollect) {
    calls.push(argsForCollect);
    return Object.assign({ ok: true, page: PAGE_FOR_TEST, images: images, skipped: [], counts: { found: images.length, overMax: 0 } }, extra || {});
  };
  collect.calls = calls;
  return collect;
}

function photosForTest(count) {
  const served = {};
  const images = [];
  for (let i = 1; i <= count; i++) {
    const url = 'https://photos.test/img/photo-' + i + '.jpg';
    served[url] = { bytes: jpegBytes(1000 + i, 700), type: 'image/jpeg' };
    images.push({ n: i, kind: 'image', url: url, link: '' });
  }
  return { served: served, images: images };
}

function recorderForTest(states) {
  const handed = { downloads: [], links: [] };
  return {
    handed: handed,
    saveWithDownloads: async function (files) {
      handed.downloads.push(files);
      return typeof states === 'function' ? states(files) : files.map(function () { return { state: 'complete', error: '' }; });
    },
    saveWithLink: function (blob, name) { handed.links.push({ blob: blob, name: name }); }
  };
}

async function zipNamesForTest(blob) {
  const zip = await globalThis.JSZip.loadAsync(new Uint8Array(await blob.arrayBuffer()));
  return Object.keys(zip.files).sort();
}

test('with the permission, one image is a file in the site\'s folder, and Chrome\'s answer is read', async function () {
  const photos = photosForTest(1);
  serveForTest(photos.served);
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({ items: null, section: '', minSize: 0 }, Object.assign({
    collect: collectForTest(photos.images),
    permission: async function () { return 'allowed'; }
  }, recorder));
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.saved, 1);
  assert.strictEqual(result.as, 'files');
  assert.strictEqual(result.confirmed, true);
  assert.deepStrictEqual(recorder.handed.downloads[0].map(function (file) { return file.filename; }), ['ABChat/photos.test/photo-1.jpg']);
  assert.ok(/^blob:/.test(recorder.handed.downloads[0][0].url), 'the worker reads a blob: address of this document, never the bytes in a message');
  assert.strictEqual(recorder.handed.links.length, 0);
  assert.deepStrictEqual(result.items[0], { n: 1, file: 'photo-1.jpg', size: '1001 x 700', bytes: '60 bytes' });
});

test('with the permission, three images are one zip in the site\'s folder: one Save dialog when Chrome asks for each file', async function () {
  const photos = photosForTest(3);
  serveForTest(photos.served);
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({}, Object.assign({ collect: collectForTest(photos.images), permission: async function () { return 'allowed'; }, now: function () { return new Date(2026, 11, 10); } }, recorder));
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.as, 'zip');
  assert.strictEqual(result.confirmed, true);
  assert.strictEqual(result.file, 'photos.test-images-2026-12-10.zip');
  assert.strictEqual(recorder.handed.downloads.length, 1);
  assert.deepStrictEqual(recorder.handed.downloads[0].map(function (file) { return file.filename; }), ['ABChat/photos.test/photos.test-images-2026-12-10.zip']);
  assert.strictEqual(recorder.handed.links.length, 0);
  assert.deepStrictEqual(result.items.map(function (item) { return item.file; }), ['photo-1.jpg', 'photo-2.jpg', 'photo-3.jpg']);
});

test('without the permission, two images are one zip handed over as a link, and the result does not claim it saved', async function () {
  const photos = photosForTest(2);
  serveForTest(photos.served);
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({}, Object.assign({ collect: collectForTest(photos.images), permission: async function () { return 'declined'; }, now: function () { return new Date(2026, 11, 10); } }, recorder));
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.as, 'zip');
  assert.strictEqual(result.confirmed, false);
  assert.strictEqual(recorder.handed.downloads.length, 0, 'nothing goes to chrome.downloads without the permission');
  assert.strictEqual(recorder.handed.links.length, 1);
  assert.strictEqual(recorder.handed.links[0].name, 'photos.test-images-2026-12-10.zip');
  assert.deepStrictEqual(await zipNamesForTest(recorder.handed.links[0].blob), ['photo-1.jpg', 'photo-2.jpg']);
  assert.match(result.note, /Settings, Downloads/);
});

test('the titles the page gives the images name the files in the zip', async function () {
  const served = {};
  const images = ['UiZvk0CbId4', 'Vt_CZ2Qus9I', 'fUFePz0A2bs'].map(function (id, i) {
    const url = 'https://i.ytimg.com/vi/' + id + '/hq720.jpg?sqp=abc';
    served[url] = { bytes: jpegBytes(720, 404), type: 'image/jpeg' };
    return { n: i + 1, kind: 'image', url: url, link: 'https://www.youtube.com/watch?v=' + id, title: i === 0 ? "He Can't Be Stopped" : (i === 1 ? 'Caf\u00e9 tour, part 2' : '') };
  });
  serveForTest(served);
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({}, Object.assign({ collect: collectForTest(images, { page: { url: 'https://www.youtube.com/', title: 'YouTube' } }), permission: async function () { return 'declined'; } }, recorder));
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.deepStrictEqual(result.items.map(function (item) { return item.file; }), ['he-cant-be-stopped.jpg', 'cafe-tour-part-2.jpg', 'hq720.jpg']);
  assert.deepStrictEqual(await zipNamesForTest(recorder.handed.links[0].blob), ['cafe-tour-part-2.jpg', 'he-cant-be-stopped.jpg', 'hq720.jpg']);
});

test('without the permission, one image is one file', async function () {
  const photos = photosForTest(1);
  serveForTest(photos.served);
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({}, Object.assign({ collect: collectForTest(photos.images), permission: async function () { return 'closed'; } }, recorder));
  assert.strictEqual(result.as, 'files');
  assert.strictEqual(recorder.handed.links.length, 1);
  assert.strictEqual(recorder.handed.links[0].name, 'photo-1.jpg');
  assert.strictEqual(recorder.handed.links[0].blob.type, 'image/jpeg');
  assert.ok(!/Settings, Downloads/.test(result.note), 'a closed window is not a no');
});

test('when the worker cannot use chrome.downloads after all, the same zip goes as a link', async function () {
  const photos = photosForTest(3);
  serveForTest(photos.served);
  const recorder = recorderForTest(function () { return null; });
  const result = await agentNs.pageDownload.run({}, Object.assign({ collect: collectForTest(photos.images), permission: async function () { return 'allowed'; } }, recorder));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.confirmed, false);
  assert.strictEqual(result.as, 'zip');
  assert.strictEqual(recorder.handed.links.length, 1);
});

test('the bytes decide: a page, an SVG and a program named .jpg are left out, a mislabelled JPEG is kept as a JPEG', async function () {
  serveForTest({
    'https://photos.test/a.jpg': { bytes: textBytes('<html>login</html>'), type: 'text/html' },
    'https://photos.test/b.svg': { bytes: textBytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), type: 'image/svg+xml' },
    'https://photos.test/c.jpg': { bytes: textBytes('MZ' + 'x'.repeat(40)), type: 'image/jpeg' },
    'https://photos.test/d.png': { bytes: jpegBytes(900, 600), type: 'image/png' }
  });
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({}, Object.assign({
    collect: collectForTest(['a.jpg', 'b.svg', 'c.jpg', 'd.png'].map(function (name, i) { return { n: i + 1, url: 'https://photos.test/' + name }; })),
    permission: async function () { return 'allowed'; }
  }, recorder));
  assert.strictEqual(result.saved, 1);
  assert.strictEqual(result.items[0].file, 'd.jpg');
  assert.deepStrictEqual(result.skipped.map(function (entry) { return entry.n + ': ' + entry.reason; }), [
    '1: Its address gave text/html, not an image.',
    '2: It is an SVG drawing, which is left out: opened from disk, an SVG can run script.',
    '3: Its address gave image/jpeg, not an image.'
  ]);
});

test('the larger linked file is saved, and the image itself when the link is not one', async function () {
  const requests = serveForTest({
    'https://cdn.test/full/1.jpg': { bytes: jpegBytes(3000, 2000), type: 'image/jpeg' },
    'https://cdn.test/t/1.jpg': { bytes: jpegBytes(300, 200), type: 'image/jpeg' },
    'https://cdn.test/full/2.jpg': { bytes: textBytes('<html>sign in</html>'), type: 'text/html' },
    'https://cdn.test/t/2.jpg': { bytes: jpegBytes(320, 200), type: 'image/jpeg' }
  });
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({}, Object.assign({
    collect: collectForTest([
      { n: 1, url: 'https://cdn.test/t/1.jpg', link: 'https://cdn.test/full/1.jpg' },
      { n: 2, url: 'https://cdn.test/t/2.jpg', link: 'https://cdn.test/full/2.jpg' }
    ]),
    permission: async function () { return 'allowed'; }
  }, recorder));
  assert.deepStrictEqual(result.items.map(function (item) { return item.size + (item.from ? ' from link' : ''); }), ['3000 x 2000 from link', '320 x 200']);
  assert.ok(!requests.some(function (request) { return request.url === 'https://cdn.test/t/1.jpg'; }), 'the thumbnail is not downloaded once the link gave the image');
});

test('cookies go only to the page\'s own site, and min_size leaves out small images', async function () {
  const requests = serveForTest({
    'https://photos.test/own.jpg': { bytes: jpegBytes(1200, 900), type: 'image/jpeg' },
    'https://cdn.other.test/icon.png': { bytes: pngBytes(64, 64), type: 'image/png' }
  });
  const recorder = recorderForTest();
  const result = await agentNs.pageDownload.run({ minSize: 100 }, Object.assign({
    collect: collectForTest([{ n: 1, url: 'https://photos.test/own.jpg' }, { n: 2, url: 'https://cdn.other.test/icon.png' }]),
    permission: async function () { return 'allowed'; }
  }, recorder));
  assert.deepStrictEqual(requests.map(function (request) { return request.url + ' ' + request.credentials; }), ['https://photos.test/own.jpg include', 'https://cdn.other.test/icon.png omit']);
  assert.strictEqual(result.saved, 1);
  assert.deepStrictEqual(result.skipped, [{ n: 2, reason: 'It is 64 x 64, smaller than min_size (100).' }]);
});

test('nothing to save is an error, never an empty ok, and a missing section names the close ones', async function () {
  serveForTest({});
  const recorder = recorderForTest();
  const empty = await agentNs.pageDownload.run({ section: 'Gallery' }, Object.assign({ collect: collectForTest([]) }, recorder));
  assert.deepStrictEqual(empty, { ok: false, error: 'The section "Gallery" has no images large enough to save.' });
  const broken = await agentNs.pageDownload.run({}, Object.assign({ collect: collectForTest([{ n: 1, url: 'https://photos.test/gone.jpg' }]), permission: async function () { return 'allowed'; } }, recorder));
  assert.strictEqual(broken.ok, false);
  assert.deepStrictEqual(broken.skipped, [{ n: 1, reason: 'The site answered 404 when it was downloaded.' }]);
  const missing = await agentNs.pageDownload.run({ section: 'Galery' }, { collect: async function () { return { ok: false, not_found: true, similar: ['Gallery'] }; } });
  assert.strictEqual(missing.ok, false);
  assert.deepStrictEqual(missing.similar, ['Gallery']);
  assert.match(missing.error, /No heading named "Galery".*"Gallery"/);
  const twice = await agentNs.pageDownload.run({ section: 'Photos' }, { collect: async function () { return { ok: false, ambiguous: true, count: 2 }; } });
  assert.match(twice.error, /2 headings named "Photos"/);
  assert.strictEqual(recorder.handed.downloads.length + recorder.handed.links.length, 0);
});

test('a stop before the files are handed over saves nothing', async function () {
  const photos = photosForTest(2);
  serveForTest(photos.served);
  const recorder = recorderForTest();
  const controller = new AbortController();
  const result = await agentNs.pageDownload.run({}, Object.assign({
    collect: collectForTest(photos.images),
    signal: controller.signal,
    permission: async function () { controller.abort(); return 'allowed'; }
  }, recorder));
  assert.strictEqual(result.cancelled, true);
  assert.strictEqual(recorder.handed.downloads.length + recorder.handed.links.length, 0);
});

test('the agent\'s tool asks the tab for the images and lets the worker open the consent window', async function () {
  const photos = photosForTest(1);
  serveForTest(photos.served);
  sentForTest.length = 0;
  chromeAnswersForTest.downloadsPermission = { ok: true, state: 'allowed' };
  chromeAnswersForTest.downloadsSave = function (message) { return { ok: true, states: message.files.map(function () { return { state: 'complete', error: '' }; }) }; };
  const collect = collectForTest(photos.images);
  const result = await agentNs.executeTool('page_download', { section: 'Trip', min_size: 50 }, { iteration: 1, collectPageImages: collect });
  assert.strictEqual(result.ok, true, JSON.stringify(result));
  assert.strictEqual(result.confirmed, true);
  assert.deepStrictEqual(collect.calls, [{ items: null, section: 'Trip', timeoutMs: rules.LIMITS.findMs, max: rules.LIMITS.maxImages }]);
  assert.deepStrictEqual(sentForTest.map(function (message) { return message.action + (message.action === 'downloadsPermission' ? ':' + message.ask : ''); }), ['downloadsPermission:true', 'downloadsSave']);
  assert.strictEqual(sentForTest[1].files[0].filename, 'ABChat/photos.test/photo-1.jpg');
  const refused = await agentNs.executeTool('page_download', { section: 'A', items: [1] }, { iteration: 1, collectPageImages: collect });
  assert.match(refused.error, /not both/);
  const noTab = await agentNs.executeTool('page_download', {}, { iteration: 1 });
  assert.match(noTab.error, /runs in the agent loop/);
  const def = agentNs.toolDefs.find(function (d) { return d.function.name === 'page_download'; });
  assert.ok(def, 'page_download is offered to the model');
  assert.deepStrictEqual(Object.keys(def.function.parameters.properties).sort(), ['items', 'min_size', 'section']);
});

test('page_view numbers and page_download share the page view rules they read', function () {
  // The tool reads credentialsFor from page_view's rules; the collector numbers with its finder.
  assert.strictEqual(typeof viewRules.credentialsFor, 'function');
  assert.strictEqual(viewRules.credentialsFor('https://photos.test/a.jpg', PAGE_FOR_TEST.url), 'include');
  assert.strictEqual(viewRules.credentialsFor('https://evil.test/a.jpg', PAGE_FOR_TEST.url), 'omit');
});
