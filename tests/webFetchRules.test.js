// Tests for agent/webFetchRules.js: how much text a flattened page holds, which fetches are worth a
// background tab, and where a URL came from. A URL the user typed, the page they were on, or a
// web_search result may be loaded in a tab with the user's sign-ins; a link that appeared only in
// page text, an attachment or a compaction summary may not, since a page could have planted it.
//
// The module is new, so every test here fails against the code before it (there was nothing to
// require). The last test fails if offscreen.html stops loading the module before toolExec.js,
// which would turn the tab retry off with no error.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const rules = require('../agent/webFetchRules.js');

const HEADER_FOR_TEST = 'Note: The following content is a flattened, simplified representation of the page DOM. It is not an exact copy of the source HTML.\n\nPage Title: Docs\nPage URL: https://docs.example.com/guide\n\n';

test('page text skips the header, tags and comments, counts an entity once, and counts alt text', () => {
  assert.strictEqual(rules.pageTextChars(HEADER_FOR_TEST + '<main><h1>Hello</h1><!-- 40 items omitted --><p>A &amp; B</p></main>'), 'Hello A x B'.length);
  assert.strictEqual(rules.pageTextChars(HEADER_FOR_TEST), 0);
  assert.strictEqual(rules.pageTextChars('<p>plain text without a header</p>'), 'plain text without a header'.length);
  assert.strictEqual(rules.pageTextChars(HEADER_FOR_TEST + '<img_png alt="Quarterly revenue by region" src="https://x.test/a.png">'), 'Quarterly revenue by region'.length);
  assert.strictEqual(rules.pageTextChars(null), 0);
});

// A tab's text keeps the site's frame, which the fetch flattener drops. Without this a tab whose page
// drew only its header and a footer of links counted as read. Checked against the count before:
// the first two assertions fail there.
test('page text leaves out the site\'s header, navigation, footer and sidebars, nested ones too', () => {
  const footerLinks = Array.from({ length: 30 }, (_, i) => '<li><a href="/l' + i + '">Footer link ' + i + '</a></li>').join('');
  assert.strictEqual(rules.pageTextChars(HEADER_FOR_TEST + '<header><a href="/">Home</a><nav><a href="/docs">Docs</a></nav></header><main></main><footer><ul>' + footerLinks + '</ul></footer>'), 0);
  assert.strictEqual(rules.pageTextChars(HEADER_FOR_TEST + '<header><div><header>Inner</header>Outer</div></header><main><p>Body text</p></main><aside>Related</aside>'), 'Body text'.length);
  assert.strictEqual(rules.pageTextChars(HEADER_FOR_TEST + '<main><p>Code: &lt;nav&gt;menu&lt;/nav&gt;</p></main>'), 'Code: xnavxmenux/navx'.length, 'a tag written as text is text');
  assert.strictEqual(rules.pageTextChars(HEADER_FOR_TEST + '<main><navbar-item>Kept</navbar-item></main>'), 'Kept'.length, 'only the tag itself, not one starting with its name');
});

test('links in a tab\'s text are made absolute against its Page URL line', () => {
  const tabText = HEADER_FOR_TEST + '<main><a href="/pay-later/overview?country=US&amp;tab=a">Overview</a> <a href="faq">FAQ</a> <a href="//cdn.example.com/x.pdf">PDF</a>'
    + ' <a href="https://other.example.org/p">Other</a> <a href="#top">Top</a> <a href="mailto:help@example.com">Mail</a> <a href="javascript:void(0)">Menu</a>'
    + ' <form action="/search"><input name="q" /></form><p>Write &lt;a href="/raw"&gt; in your page.</p></main>';
  const out = rules.absoluteLinks(tabText, 'https://ignored.example.net/');
  assert.ok(out.includes('href="https://docs.example.com/pay-later/overview?country=US&amp;tab=a"'), 'a path, with its & still written as &amp;');
  assert.ok(out.includes('href="https://docs.example.com/faq"'), 'a relative path, against the page\'s own folder');
  assert.ok(out.includes('href="https://cdn.example.com/x.pdf"'), 'a link without a scheme');
  assert.ok(out.includes('href="https://other.example.org/p"'));
  assert.ok(out.includes('href="#top"') && out.includes('href="mailto:help@example.com"') && out.includes('href="javascript:void(0)"'));
  assert.ok(out.includes('action="https://docs.example.com/search"'));
  assert.ok(out.includes('Write &lt;a href="/raw"&gt; in your page.'), 'a code sample in the text is left alone');
  assert.ok(out.startsWith(HEADER_FOR_TEST), 'the header is unchanged');
  assert.strictEqual(rules.absoluteLinks('<a href="/x">X</a>', 'https://fallback.example.com/a/b'), '<a href="https://fallback.example.com/x">X</a>', 'without a Page URL line, the fallback');
  assert.strictEqual(rules.absoluteLinks('<a href="/x">X</a>', 'not a url'), '<a href="/x">X</a>', 'without any URL, unchanged');
  assert.strictEqual(rules.absoluteLinks(null, ''), '');
});

test('a page under 200 characters of text is thin, and 200 is not', () => {
  assert.strictEqual(rules.THIN_PAGE_TEXT_CHARS, 200);
  assert.strictEqual(rules.isThin(199), true);
  assert.strictEqual(rules.isThin(200), false);
});

test('a thin GET page or a 401, 403, 429 or 503 is worth a tab, and nothing else is', () => {
  const thin = { method: 'GET', ok: true, isHtml: true, textChars: 26 };
  assert.strictEqual(rules.tabRetryReason(thin), 'thin');
  assert.strictEqual(rules.tabRetryReason(Object.assign({}, thin, { textChars: 5000 })), '');
  [401, 403, 429, 503].forEach((status) => {
    assert.strictEqual(rules.tabRetryReason({ method: 'GET', ok: false, status }), 'status', 'status ' + status);
  });
  [404, 410, 500, undefined].forEach((status) => {
    assert.strictEqual(rules.tabRetryReason({ method: 'GET', ok: false, status }), '', 'status ' + status);
  });
  assert.strictEqual(rules.tabRetryReason(Object.assign({}, thin, { method: 'POST' })), '', 'a tab cannot send a body');
  assert.strictEqual(rules.tabRetryReason(Object.assign({}, thin, { hasHeaders: true })), '', 'a tab cannot send custom headers');
  assert.strictEqual(rules.tabRetryReason(Object.assign({}, thin, { fromTab: true })), '', 'content from a tab would come back the same');
  assert.strictEqual(rules.tabRetryReason(Object.assign({}, thin, { isHtml: false })), '', 'only an HTML page is built by scripts');
});

const URL_FOR_TEST = 'https://developer.paypal.com/pay-later/overview';

function searchExchangeForTest(urlInResult) {
  return [
    { role: 'assistant', content: '', tool_calls: [{ id: 's1', type: 'function', function: { name: 'web_search', arguments: '{"query":"pay later"}' } }] },
    { role: 'tool', tool_call_id: 's1', content: JSON.stringify({ ok: true, summary: 'See the overview.', results: [{ title: 'Overview', url: urlInResult }] }) }
  ];
}

test('a URL the user typed is theirs, bare or in <user_message>, with or without its scheme', () => {
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: 'Read ' + URL_FOR_TEST + ' please' }]), 'user');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: '<attached_context>\n<note id="3">x</note>\n</attached_context>\n<user_message>\nSee ' + URL_FOR_TEST + '.\n</user_message>' }]), 'user');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: 'see developer.paypal.com/pay-later/overview' }]), 'user');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: 'see http://developer.paypal.com/pay-later/overview' }]), 'user');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }, { type: 'text', text: 'what about ' + URL_FOR_TEST }] }]), 'user');
});

test('the page the user was on, from <current_page>, is theirs, with its attribute decoded', () => {
  const pageUrl = 'https://www.paypal.com/mep/dashboard?a=1&b=2';
  const content = '<current_page title="Home" url="https://www.paypal.com/mep/dashboard?a=1&amp;b=2" />\n<user_message>\nWhere is the setting?\n</user_message>';
  assert.strictEqual(rules.urlOrigin(pageUrl, [{ role: 'user', content }]), 'user');
});

test('a web_search result holds the URL, and so does its summary', () => {
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, searchExchangeForTest(URL_FOR_TEST)), 'search');
  const cited = [
    { role: 'assistant', content: '', tool_calls: [{ id: 's2', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 's2', content: JSON.stringify({ ok: true, summary: 'Eligibility rules ([developer.paypal.com](' + URL_FOR_TEST + '?utm_source=openai)).', results: [] }) }
  ];
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST + '?utm_source=openai', cited), 'search');
});

test('a link only in page text, an attachment or a compaction summary is nobody\'s', () => {
  const fromPage = [
    { role: 'user', content: 'Summarize this page' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'p1', type: 'function', function: { name: 'page_read', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'p1', content: JSON.stringify({ ok: true, content: '<a href="' + URL_FOR_TEST + '">more</a>' }) }
  ];
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, fromPage), '');
  const attached = '<attached_context>\n<page_element title="x" url="https://shop.test/">\n<a href="' + URL_FOR_TEST + '">link</a>\n</page_element>\n</attached_context>\n<user_message>\nWhat is this?\n</user_message>';
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: attached }]), '');
  const onlyAttached = '<attached_context>\n<pasted_text>' + URL_FOR_TEST + '</pasted_text>\n</attached_context>';
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: onlyAttached }]), '');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: '<conversation_summary>\nThe page linked ' + URL_FOR_TEST + '\n</conversation_summary>' }]), '');
  // A web_fetch result is page text too, though it is a tool result like a search's.
  const fromFetch = [
    { role: 'assistant', content: '', tool_calls: [{ id: 'f1', type: 'function', function: { name: 'web_fetch', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'f1', content: JSON.stringify({ ok: true, content: 'Go to ' + URL_FOR_TEST }) }
  ];
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, fromFetch), '');
});

test('a longer address that starts with the URL is a different page', () => {
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: 'see ' + URL_FOR_TEST + '/details' }]), '');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: 'see ' + URL_FOR_TEST + '?tab=uk' }]), '');
  assert.strictEqual(rules.urlOrigin('https://paypal.com/a', [{ role: 'user', content: 'see notpaypal.com/a' }]), '');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, [{ role: 'user', content: 'see ' + URL_FOR_TEST + '.' }]), 'user', 'a full stop after it is not part of it');
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, searchExchangeForTest(URL_FOR_TEST + '-v2')), '');
});

test('no messages or no usable URL gives no origin', () => {
  assert.strictEqual(rules.urlOrigin(URL_FOR_TEST, null), '');
  assert.strictEqual(rules.urlOrigin('', [{ role: 'user', content: URL_FOR_TEST }]), '');
  assert.strictEqual(rules.urlOrigin('ftp://x.test/a', [{ role: 'user', content: 'ftp://x.test/a' }]), '');
});

test('offscreen.html loads the rules before toolExec.js, which reads them at call time', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'offscreen', 'offscreen.html'), 'utf8');
  const rulesAt = html.indexOf('src="../agent/webFetchRules.js"');
  const toolExecAt = html.indexOf('src="../agent/toolExec.js"');
  assert.ok(rulesAt !== -1, 'agent/webFetchRules.js is in offscreen.html');
  assert.ok(toolExecAt !== -1 && rulesAt < toolExecAt, 'and comes before agent/toolExec.js');
});
