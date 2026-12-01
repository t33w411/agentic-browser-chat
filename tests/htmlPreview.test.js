// Tests for the Rendered view of an HTML chip's preview (panel/panelHtmlPreview.js): the document
// it builds for the sandboxed frame, the sandbox and policy it uses, and the manifest entries that
// let the panel frame preview/htmlPreview.html. Node has no frame, so whether scripts actually stay
// off, images load and links open a tab is covered by the browser suite
// tests/browser/extension/htmlPreview.mjs.
//
// Each rewrite test was checked against the module with that rewrite taken out (no closing-tag
// strip, no <base> strip, no refresh strip, no target strip, no fragment-href strip, a tag pattern
// that ends at the first '>', and the prefix placed before the doctype), and fails there.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..');
const htmlPreview = require('../panel/panelHtmlPreview.js');

function build(htmlForBuild, baseUrlForBuild) {
  return htmlPreview.buildDocument(htmlForBuild, { baseUrl: baseUrlForBuild }).html;
}

function countOf(haystackForCount, needleForCount) {
  return haystackForCount.split(needleForCount).length - 1;
}

// ---------------------------------------------------------------------------
// The sandbox and the policy
// ---------------------------------------------------------------------------

test('the frame sandbox never lets a script run or the page reach its parent', function () {
  const flagsForTest = htmlPreview.FRAME_SANDBOX.split(/\s+/);
  ['allow-scripts', 'allow-same-origin', 'allow-forms', 'allow-top-navigation', 'allow-modals', 'allow-downloads'].forEach(function (flagForTest) {
    assert.ok(flagsForTest.indexOf(flagForTest) === -1, flagForTest);
  });
  assert.deepStrictEqual(flagsForTest.sort(), ['allow-popups', 'allow-popups-to-escape-sandbox']);
});

test('the policy written into the page blocks scripts, plugins, frames and form posts', function () {
  ["script-src 'none'", "object-src 'none'", "frame-src 'none'", "form-action 'none'"].forEach(function (partForTest) {
    assert.ok(htmlPreview.CONTENT_POLICY.indexOf(partForTest) !== -1, partForTest);
  });
  assert.ok(htmlPreview.CONTENT_POLICY.indexOf('img-src') === -1, 'images are allowed to load');
});

// ---------------------------------------------------------------------------
// Where the prefix goes
// ---------------------------------------------------------------------------

test('a fragment gets a doctype, then the policy, referrer, base and style, then the fragment', function () {
  const outForTest = build('<div>Card one</div>', '');
  assert.ok(outForTest.indexOf('<!doctype html><meta http-equiv="Content-Security-Policy" content="') === 0, outForTest.slice(0, 120));
  assert.ok(outForTest.indexOf('<meta name="referrer" content="no-referrer">') !== -1);
  assert.ok(outForTest.indexOf('<base target="_blank">') !== -1);
  assert.ok(outForTest.endsWith('</style><div>Card one</div>'), outForTest.slice(-60));
});

test('a document keeps its doctype first, and the prefix follows it', function () {
  const sourceForTest = '<!-- saved --><!DOCTYPE html>\n<html lang="en"><head><title>T</title></head><body>B</body></html>';
  const outForTest = build(sourceForTest, '');
  assert.ok(outForTest.indexOf('<!-- saved --><!DOCTYPE html><meta http-equiv="Content-Security-Policy"') === 0, outForTest.slice(0, 120));
  assert.ok(outForTest.endsWith('\n<html lang="en"><head><title>T</title></head><body>B</body></html>'));
});

test('a document with no doctype keeps quirks mode, so none is added', function () {
  const outForTest = build('<html><body><p>Old page</p></body></html>', '');
  assert.ok(outForTest.indexOf('<meta http-equiv="Content-Security-Policy"') === 0, outForTest.slice(0, 80));
  assert.strictEqual(countOf(outForTest.toLowerCase(), '<!doctype'), 0);
});

// ---------------------------------------------------------------------------
// The base URL
// ---------------------------------------------------------------------------

test('a web page address becomes the base, so relative images resolve to the page they came from', function () {
  const outForTest = build('<img src="logo.png">', 'https://shop.example.com/items/42?ref=a');
  assert.ok(outForTest.indexOf('<base href="https://shop.example.com/items/42?ref=a" target="_blank">') !== -1, outForTest);
});

test('only http and https addresses become the base', function () {
  ['chrome-extension://abc/panel.html', 'file:///Users/me/page.html', 'javascript:alert(1)', 'not a url', ''].forEach(function (urlForTest) {
    const outForTest = build('<p>x</p>', urlForTest);
    assert.ok(outForTest.indexOf('<base target="_blank">') !== -1, urlForTest);
    assert.ok(outForTest.indexOf('<base href=') === -1, urlForTest);
  });
});

test('a base address cannot break out of its attribute', function () {
  const outForTest = build('<p>x</p>', 'https://example.com/?q="><script>alert(1)</script>');
  assert.strictEqual(countOf(outForTest, '<script'), 0, outForTest);
  assert.ok(outForTest.indexOf('<base href="https://example.com/?q=%22%3E%3Cscript%3Ealert(1)%3C/script%3E" target="_blank">') !== -1, outForTest);
});

test('the preview\'s base is the only one: the document\'s own are removed', function () {
  const outForTest = build('<head><base href="https://elsewhere.test/"><BASE target=_self></head><a href="/x">x</a>', 'https://example.com/a');
  assert.strictEqual(countOf(outForTest.toLowerCase(), '<base'), 1, outForTest);
  assert.ok(outForTest.indexOf('elsewhere.test') === -1);
});

// ---------------------------------------------------------------------------
// Rewrites
// ---------------------------------------------------------------------------

test('image placeholders from the flattener become images, and their stray closing tags go', function () {
  const outForTest = build('<p>a<img_jpg src="/a.jpg" alt="A">b<img_png src="/b.png"></img_png>c<img_svg alt="Logo">d</p>', '');
  assert.ok(outForTest.endsWith('<p>a<img src="/a.jpg" alt="A">b<img src="/b.png">c<img alt="Logo">d</p>'), outForTest.slice(-90));
});

test('text that merely mentions img_jpg is left alone', function () {
  const outForTest = build('<p>Save it as img_jpg or &lt;img_png&gt;.</p>', '');
  assert.ok(outForTest.endsWith('<p>Save it as img_jpg or &lt;img_png&gt;.</p>'));
});

test('a refresh is removed and other meta tags stay', function () {
  const outForTest = build('<meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/next"><meta HTTP-EQUIV=Refresh content=5><meta name="viewport" content="width=device-width">', '');
  assert.strictEqual(countOf(outForTest.toLowerCase(), 'refresh'), 0, outForTest);
  assert.ok(outForTest.indexOf('<meta charset="utf-8">') !== -1);
  assert.ok(outForTest.indexOf('<meta name="viewport" content="width=device-width">') !== -1);
});

test('a link loses its own target, so it opens in a new tab through the base', function () {
  const outForTest = build('<a href="https://x.test/1" target="_self">1</a><a target=\'_top\' href=/2>2</a><a href=/3 target=_parent>3</a><map><area target="_self" href="/4"></map>', '');
  assert.strictEqual(countOf(outForTest, 'target='), 1, outForTest);
  assert.ok(outForTest.indexOf('<a href="https://x.test/1">1</a><a href=/2>2</a><a href=/3>3</a><map><area href="/4"></map>') !== -1, outForTest);
});

test('a quoted ">" inside a link does not end the tag early', function () {
  const outForTest = build('<a title="a > b" target="_self" href="https://x.test/">x</a>', '');
  assert.ok(outForTest.indexOf('<a title="a > b" href="https://x.test/">x</a>') !== -1, outForTest);
});

test('an in-page "#" link becomes text, since it would open the source page instead of scrolling', function () {
  const outForTest = build('<a href="#intro">Intro</a><a href=" #more" class="toc">More</a><a href="https://x.test/#y">Away</a>', 'https://example.com/doc');
  assert.ok(outForTest.indexOf('<a>Intro</a><a class="toc">More</a><a href="https://x.test/#y">Away</a>') !== -1, outForTest);
});

test('only a and area tags are rewritten, and data-target is not a target', function () {
  const outForTest = build('<abbr title="t" target="_self">A</abbr><address target="x">B</address><a data-target="menu" href="/m">M</a>', '');
  assert.ok(outForTest.indexOf('<abbr title="t" target="_self">A</abbr><address target="x">B</address><a data-target="menu" href="/m">M</a>') !== -1, outForTest);
});

// ---------------------------------------------------------------------------
// Size
// ---------------------------------------------------------------------------

test('past the cap the first part renders and the result says it was cut', function () {
  const maxForTest = htmlPreview.MAX_RENDER_CHARS;
  const sourceForTest = '<p>' + 'x'.repeat(maxForTest + 10) + '</p>';
  const builtForTest = htmlPreview.buildDocument(sourceForTest, {});
  assert.strictEqual(builtForTest.truncated, true);
  assert.strictEqual(builtForTest.totalChars, sourceForTest.length);
  assert.strictEqual(builtForTest.renderedChars, maxForTest);
  assert.ok(builtForTest.html.indexOf('</p>') === -1);
  const smallForTest = htmlPreview.buildDocument('<p>x</p>', {});
  assert.strictEqual(smallForTest.truncated, false);
  assert.strictEqual(smallForTest.renderedChars, 8);
});

// ---------------------------------------------------------------------------
// The script lists and the manifest
// ---------------------------------------------------------------------------

function tabMessagingListForTest() {
  const sourceForTest = fs.readFileSync(path.join(REPO_ROOT, 'background/tabMessaging.js'), 'utf8');
  const blockForTest = sourceForTest.slice(sourceForTest.indexOf('injectableJsFilesForTabMessaging = ['));
  return blockForTest.slice(0, blockForTest.indexOf('];')).match(/"[^"]+"/g).map(function (q) { return q.slice(1, -1); });
}

function manifestForTest() {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'manifest.json'), 'utf8'));
}

test('the module loads once in both content-script lists, before panelRuntime.js, and not offscreen', function () {
  const manifestListForTest = manifestForTest().content_scripts.find(function (entry) { return entry.js.indexOf('panel/panelRuntime.js') !== -1; }).js;
  [['manifest.json', manifestListForTest], ['background/tabMessaging.js', tabMessagingListForTest()]].forEach(function (pairForTest) {
    const listForTest = pairForTest[1];
    assert.strictEqual(listForTest.filter(function (f) { return f === 'panel/panelHtmlPreview.js'; }).length, 1, pairForTest[0]);
    assert.ok(listForTest.indexOf('panel/panelHtmlPreview.js') < listForTest.indexOf('panel/panelRuntime.js'), pairForTest[0]);
  });
  const offscreenForTest = fs.readFileSync(path.join(REPO_ROOT, 'offscreen/offscreen.html'), 'utf8');
  assert.ok(offscreenForTest.indexOf('panelHtmlPreview.js') === -1);
});

test('the preview page is a sandboxed, web-accessible page whose sandbox lets links open a tab', function () {
  const manifestValueForTest = manifestForTest();
  assert.deepStrictEqual(manifestValueForTest.sandbox.pages, ['preview/htmlPreview.html']);
  const policyForTest = manifestValueForTest.content_security_policy.sandbox;
  const sandboxDirectiveForTest = policyForTest.split(';')[0].trim().split(/\s+/);
  assert.strictEqual(sandboxDirectiveForTest[0], 'sandbox');
  ['allow-scripts', 'allow-popups', 'allow-popups-to-escape-sandbox'].forEach(function (flagForTest) {
    assert.ok(sandboxDirectiveForTest.indexOf(flagForTest) !== -1, flagForTest);
  });
  assert.ok(sandboxDirectiveForTest.indexOf('allow-same-origin') === -1);
  assert.ok(/script-src 'self'(;|$)/.test(policyForTest), policyForTest);
  assert.ok(policyForTest.indexOf('unsafe-inline') === -1 && policyForTest.indexOf('unsafe-eval') === -1);
  const resourcesForTest = manifestValueForTest.web_accessible_resources[0].resources;
  ['preview/htmlPreview.html', 'preview/htmlPreview.js', 'panel/panelHtmlPreview.js'].forEach(function (fileForTest) {
    assert.ok(resourcesForTest.indexOf(fileForTest) !== -1, fileForTest);
  });
  assert.strictEqual(htmlPreview.PAGE_PATH, 'preview/htmlPreview.html');
});

test('the preview page loads the module before its own script', function () {
  const pageForTest = fs.readFileSync(path.join(REPO_ROOT, 'preview/htmlPreview.html'), 'utf8');
  const moduleAtForTest = pageForTest.indexOf('<script src="../panel/panelHtmlPreview.js"></script>');
  const ownAtForTest = pageForTest.indexOf('<script src="htmlPreview.js"></script>');
  assert.ok(moduleAtForTest !== -1 && ownAtForTest !== -1 && moduleAtForTest < ownAtForTest);
  assert.ok(pageForTest.indexOf('<meta charset="utf-8">') !== -1);
});
