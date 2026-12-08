// agent/pageMarkdown.js: a part of a page as Markdown for a macro's "Copy text" step, and the
// section a name points at. The trees here are built by a small parser below with no layout, so
// display and visibility come from tags and inline styles (the module's defaults). The live page's
// answers (computed style, a 1 px box, shadow roots) are covered by the macros browser suite.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const pm = require('../agent/pageMarkdown.js');
const macroRules = require('../agent/macroRules.js');

const VOID_TAGS = { br: 1, hr: 1, img: 1, input: 1, meta: 1, link: 1, source: 1, wbr: 1 };

function makeElement(tag, attrs, parent) {
  return {
    nodeType: 1,
    localName: tag,
    nodeName: tag.toUpperCase(),
    attrs: attrs,
    childNodes: [],
    parentNode: parent,
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null; }
  };
}

function decode(text) {
  return text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m, name) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' })[name]);
}

// Enough HTML for these tests: tags, quoted attributes, void tags, text and a few entities.
function parse(html) {
  const root = makeElement('body', {}, null);
  let current = root;
  const re = /<!--[\s\S]*?-->|<\/([a-z0-9]+)\s*>|<([a-z0-9]+)((?:\s+[a-z-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*\/?>|([^<]+)/gi;
  let match;
  while ((match = re.exec(html))) {
    if (match[1]) {
      let node = current;
      while (node && node.localName !== match[1].toLowerCase()) node = node.parentNode;
      if (node && node.parentNode) current = node.parentNode;
    } else if (match[2]) {
      const attrs = {};
      const attrRe = /([a-z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/gi;
      let attr;
      while ((attr = attrRe.exec(match[3] || ''))) attrs[attr[1].toLowerCase()] = decode(attr[2] != null ? attr[2] : (attr[3] != null ? attr[3] : ''));
      const el = makeElement(match[2].toLowerCase(), attrs, current);
      current.childNodes.push(el);
      if (!VOID_TAGS[el.localName]) current = el;
    } else if (match[4]) {
      current.childNodes.push({ nodeType: 3, nodeValue: decode(match[4]), parentNode: current, childNodes: [] });
    }
  }
  return root;
}

function md(html, options) {
  return pm.toMarkdown([parse(html)], options).markdown;
}

function byId(root, id) {
  if (root.attrs && root.attrs.id === id) return root;
  for (const kid of root.childNodes) {
    const found = kid.nodeType === 1 ? byId(kid, id) : null;
    if (found) return found;
  }
  return null;
}

// A visually hidden label, as sites mark text meant only for screen readers.
const srOnlyLook = (el) => (el.getAttribute('class') === 'sr-only' ? { skip: true } : pm.defaultLook(el));

// ---- Markdown ----

test('headings, paragraphs and inline emphasis', function () {
  assert.strictEqual(
    md('<h1>Title</h1><p>One <b>bold</b> and <i>slanted</i> word.</p><div>Two</div><h3>Sub</h3><p>Three <code>x = 1</code></p>'),
    '# Title\n\nOne **bold** and *slanted* word.\n\nTwo\n\n### Sub\n\nThree `x = 1`'
  );
});

test('text the user cannot see is left out', function () {
  const html = '<p>shown</p><p hidden>hidden attribute</p><p style="display:none">display none</p>' +
    '<details><summary>Summary</summary><p>closed details</p></details>' +
    '<div style="visibility:hidden">invisible <span style="visibility:visible">but this shows</span></div>' +
    '<script>var x = 1;</script><style>p { color: red }</style>';
  assert.strictEqual(md(html), 'shown\n\nSummary\n\nbut this shows');
});

test('a flex row is one line, so a timestamp stays with its caption', function () {
  const html = '<div class="segment" style="display:flex"><div>0:00</div><div class="sr-only">0 seconds</div><div>I hate to be the one to tell you this</div></div>' +
    '<div class="segment" style="display:flex"><div>0:09</div><div class="sr-only">9 seconds</div><div>but this might be a rugpull. [music]</div></div>';
  assert.strictEqual(md(html, { look: srOnlyLook }), '0:00 I hate to be the one to tell you this\n\n0:09 but this might be a rugpull. [music]');
  // The same rows stacked in a column stay separate lines.
  assert.strictEqual(md('<div style="display:flex; flex-direction:column"><div>a</div><div>b</div></div>'), 'a\n\nb');
});

test('a row whose items hold structure of their own keeps them as blocks', function () {
  assert.strictEqual(md('<div style="display:flex"><div><h2>Left</h2><p>one</p></div><div><p>right</p></div></div>'), '## Left\n\none\n\nright');
});

test('lists keep their nesting and their numbering', function () {
  assert.strictEqual(
    md('<ul><li>Apples<ul><li>Green</li></ul></li><li>Pears</li></ul><ol start="3"><li>three</li><li>four</li></ol>'),
    '- Apples\n  - Green\n- Pears\n\n3. three\n4. four'
  );
});

test('links point at their address, and a script link keeps its text only', function () {
  assert.strictEqual(
    md('<p><a href="https://example.com/a b(1)">Read it</a>, <a href="https://example.com/x">https://example.com/x</a> and <a href="javascript:void(0)">Nothing</a>.</p>'),
    'Read it, https://example.com/x and Nothing.'.replace('Read it', '[Read it](https://example.com/a%20b%281%29)')
  );
});

test('a table of one line per cell becomes a Markdown table; a layout table does not', function () {
  assert.strictEqual(
    md('<table><tr><th>Name</th><th>Price</th></tr><tr><td>Tea | green</td><td>2</td></tr><tr><td>Milk</td></tr></table>'),
    '| Name | Price |\n| --- | --- |\n| Tea \\| green | 2 |\n| Milk |  |'
  );
  assert.strictEqual(md('<table><tr><td><p>First</p><p>Second</p></td></tr></table>'), 'First\n\nSecond');
});

test('code keeps its lines in a fence longer than any backticks inside', function () {
  assert.strictEqual(md('<pre class="language-js">const a = `x`;\n  ```\nreturn a;</pre>'), '````js\nconst a = `x`;\n  ```\nreturn a;\n````');
});

test('quotes and line breaks', function () {
  assert.strictEqual(md('<blockquote><p>One</p><p>Two<br>Three</p></blockquote>'), '> One\n>\n> Two\n> Three');
});

test('page text that Markdown would read as markup is escaped, and nothing else is', function () {
  assert.strictEqual(md('<p>1. not a list</p>'), '1\\. not a list');
  assert.strictEqual(md('<p># not a heading</p>'), '\\# not a heading');
  assert.strictEqual(md('<p>- not an item</p>'), '\\- not an item');
  assert.strictEqual(md('<p>*stars* and snake_case and _under_</p>'), '\\*stars\\* and snake_case and \\_under\\_');
  assert.strictEqual(md('<p>[text](not a link)</p>'), '\\[text\\](not a link)');
  assert.strictEqual(md('<p>&lt;b&gt;tag&lt;/b&gt; &amp;amp;</p>'), '\\<b>tag\\</b> \\&amp;');
  // A bracketed word is not a link, so it is left as the page wrote it.
  assert.strictEqual(md('<p>[music] and $112 million</p>'), '[music] and $112 million');
});

test('short button labels and form fields are controls, not text', function () {
  const longLabel = 'This whole paragraph sits inside a button, which some sites do for cards';
  assert.strictEqual(md('<p>Text</p><button>Show more</button><input value="typed"><textarea>draft</textarea><button>' + longLabel + '</button>'), 'Text\n\n' + longLabel);
});

test('a copy past the limit stops at a block and says the rest was left out', function () {
  let html = '';
  for (let i = 0; i < 40; i++) html += '<p>Paragraph number ' + i + ' with some words in it.</p>';
  const out = pm.toMarkdown([parse(html)], { maxChars: 300 });
  assert.strictEqual(out.truncated, true);
  assert.match(out.markdown, /^Paragraph number 0 /);
  assert.match(out.markdown, /\*Copied up to 300 characters\. The rest was left out\.\*$/);
  assert.ok(out.markdown.length < 400, out.markdown.length);
  const whole = pm.toMarkdown([parse(html)]);
  assert.strictEqual(whole.truncated, false);
  assert.strictEqual(whole.markdown.split('\n\n').length, 40);
});

test('a single block longer than the limit keeps its lines up to it', function () {
  let html = '<ul>';
  for (let i = 0; i < 100; i++) html += '<li>item ' + i + '</li>';
  const out = pm.toMarkdown([parse(html + '</ul>')], { maxChars: 120 });
  assert.match(out.markdown, /^- item 0\n- item 1\n/);
  assert.match(out.markdown, /The rest was left out/);
});

// ---- Finding a section ----

const TRANSCRIPT_PAGE =
  '<div id="primary"><h1>Pasta night</h1><p>Video description</p><button>Show transcript</button></div>' +
  '<div id="panels">' +
    '<div id="transcript-panel"><div class="header"><h2><span>Transcript</span></h2><button>Close</button></div>' +
      '<div class="body"><h3>Chapter 1: Water</h3><div style="display:flex"><div>0:00</div><div>Boil the water</div></div>' +
      '<h3>Chapter 2: Salt</h3><div style="display:flex"><div>0:12</div><div>Salt it well</div></div></div></div>' +
    '<div id="comments-panel"><h2>Comments 12</h2><p>Nice</p></div>' +
    '<div id="old-panel" hidden><h2>Transcript</h2><p>stale copy</p></div>' +
  '</div>';

test('a heading names everything under it, up to the next heading of its rank', function () {
  const root = parse(TRANSCRIPT_PAGE);
  const found = pm.findSections(root, 'transcript', { nameMatches: macroRules.nameMatches });
  assert.strictEqual(found.sections.length, 1, 'the hidden copy does not count');
  assert.deepStrictEqual(found.sections[0].nodes, [byId(root, 'transcript-panel')]);
  assert.strictEqual(pm.toMarkdown(found.sections[0].nodes).markdown,
    '## Transcript\n\n### Chapter 1: Water\n\n0:00 Boil the water\n\n### Chapter 2: Salt\n\n0:12 Salt it well');
});

test('a heading with a count after its name is found by the name', function () {
  const root = parse(TRANSCRIPT_PAGE);
  const found = pm.findSections(root, 'Comments', { nameMatches: macroRules.nameMatches });
  assert.deepStrictEqual(found.sections.map((s) => s.nodes), [[byId(root, 'comments-panel')]]);
  // The default match takes the exact name only.
  assert.strictEqual(pm.findSections(root, 'Comments').sections.length, 0);
});

test('two visible sections with the name are both returned, for the caller to refuse', function () {
  const root = parse('<section><h2>Notes</h2><p>a</p></section><section><h2>Notes</h2><p>b</p></section>');
  assert.strictEqual(pm.findSections(root, 'Notes').sections.length, 2);
});

test('on a flat page a section is its heading and the siblings after it', function () {
  const root = parse('<article><h2>Intro</h2><p>one</p><p>two</p><h2>Method</h2><p>three</p><h3>Detail</h3><p>four</p><h2>End</h2><p>five</p></article>');
  const found = pm.findSections(root, 'Method');
  assert.strictEqual(pm.toMarkdown(found.sections[0].nodes).markdown, '## Method\n\nthree\n\n### Detail\n\nfour');
  // A heading wrapped in its own box ends the same way.
  const wrapped = parse('<main><div><h2>A</h2></div><p>a text</p><div><h2>B</h2></div><p>b text</p></main>');
  assert.strictEqual(pm.toMarkdown(pm.findSections(wrapped, 'A').sections[0].nodes).markdown, '## A\n\na text');
});

test('a labelled dialog or region is found when no heading has the name', function () {
  const root = parse('<div role="dialog" aria-label="Share"><p>Copy link</p></div><section aria-label="Contact details"><h2>Contact</h2><p>Phone</p></section>');
  const share = pm.findSections(root, 'share');
  assert.strictEqual(share.sections.length, 1);
  assert.strictEqual(pm.toMarkdown(share.sections[0].nodes).markdown, 'Copy link');
  // A heading wins over a label, so a labelled section with a heading of that name is one match.
  const both = parse('<section aria-label="Contact"><h2>Contact</h2><p>Phone</p></section>');
  assert.strictEqual(pm.findSections(both, 'Contact').sections.length, 1);
});

test('a name not on the page finds nothing and suggests close names', function () {
  const found = pm.findSections(parse(TRANSCRIPT_PAGE), 'Transcripts');
  assert.deepStrictEqual(found.sections, []);
  assert.deepStrictEqual(found.similar, ['Transcript']);
  assert.deepStrictEqual(pm.findSections(parse(TRANSCRIPT_PAGE), '  ').sections, []);
});

// ---- Joining a scrolled list ----
// A copy that scrolls a list which keeps only the rows near the screen reads the section at each
// position: its heading, the rows drawn there, and whatever sits under the list. Checked in a
// scratch copy against three wrong joins. Adding each position's blocks the copy did not hold yet
// failed five of these. Joining at the longest run without first setting aside the shared heading
// and footer failed the no-shared-row test: it joined on the footer and dropped rows 20 to 22.
// Following every run back to the start failed the time test (46 seconds where this takes 45 ms).

function rows(from, to) {
  const out = [];
  for (let n = from; n <= to; n++) out.push('0:' + String(n).padStart(2, '0') + ' Row ' + n);
  return out;
}

test('a list that only grows is joined into one copy of every row', function () {
  const first = ['## Chat log'].concat(rows(0, 9), ['Live chat replay']);
  const later = ['## Chat log'].concat(rows(0, 19), ['Live chat replay']);
  assert.deepStrictEqual(pm.mergeBlocks(first, later), later);
});

test('a list that drops rows off screen is joined at the rows two positions share, heading once and footer last', function () {
  let copied = ['## Chat log'].concat(rows(0, 9), ['Live chat replay']);
  copied = pm.mergeBlocks(copied, ['## Chat log'].concat(rows(7, 16), ['Live chat replay']));
  copied = pm.mergeBlocks(copied, ['## Chat log'].concat(rows(15, 24), ['Live chat replay']));
  assert.deepStrictEqual(copied, ['## Chat log'].concat(rows(0, 24), ['Live chat replay']));
});

test('one shared row is enough, and wins over the heading seen again', function () {
  const copied = ['## Chat log'].concat(rows(0, 9));
  assert.deepStrictEqual(pm.mergeBlocks(copied, ['## Chat log'].concat(rows(9, 18))), ['## Chat log'].concat(rows(0, 18)));
});

test('at the end of the list, a position that shows only rows already copied adds nothing', function () {
  const copied = ['## Chat log'].concat(rows(0, 9), ['Live chat replay']);
  assert.deepStrictEqual(pm.mergeBlocks(copied, ['## Chat log'].concat(rows(5, 9), ['Live chat replay'])), copied);
});

test('rows that read the same are kept as many times as the page has them', function () {
  const copied = ['## Chat', 'a: hi', 'b: lol', 'c: lol'];
  assert.deepStrictEqual(pm.mergeBlocks(copied, ['## Chat', 'b: lol', 'c: lol', 'c: lol', 'd: bye']), ['## Chat', 'a: hi', 'b: lol', 'c: lol', 'c: lol', 'd: bye']);
});

test('a position that shares no row with the copy adds its rows before the footer, not nothing', function () {
  const copied = ['## Chat log'].concat(rows(0, 4), ['Live chat replay']);
  assert.deepStrictEqual(pm.mergeBlocks(copied, ['## Chat log'].concat(rows(20, 22), ['Live chat replay'])),
    ['## Chat log'].concat(rows(0, 4), rows(20, 22), ['Live chat replay']));
  assert.deepStrictEqual(pm.mergeBlocks([], ['x']), ['x']);
  assert.deepStrictEqual(pm.mergeBlocks(['x'], []), ['x']);
});

test('a long copy is joined in time, since only its end is searched', function () {
  // In a child process with a time limit, so a join that follows every run back to the start hangs
  // this test, not the whole suite. The first block differs, so nothing is set aside as a heading.
  const script = [
    "const pm = require(" + JSON.stringify(require.resolve('../agent/pageMarkdown.js')) + ");",
    "const rows = (a, b) => { const out = []; for (let n = a; n <= b; n++) out.push('Row ' + n); return out; };",
    "const merged = pm.mergeBlocks(['Older log'].concat(rows(0, 149999)), ['Newer log'].concat(rows(0, 150009)));",
    "process.stdout.write(merged.length + ' ' + merged[0] + ' ' + merged[merged.length - 1]);"
  ].join('\n');
  const run = require('node:child_process').spawnSync(process.execPath, ['-e', script], { timeout: 5000, encoding: 'utf8' });
  assert.strictEqual(run.signal, null, 'the join did not finish within 5 seconds');
  assert.strictEqual(run.stdout, '150011 Older log Row 150009', run.stderr);
});

test('blocks joined later read as toMarkdown, limit note included', function () {
  const nodes = parse('<h2>Notes</h2><p>One.</p><p>Two.</p>');
  const got = pm.toBlocks(nodes);
  assert.deepStrictEqual(got.blocks, ['## Notes', 'One.', 'Two.']);
  assert.strictEqual(got.full, false);
  assert.deepStrictEqual(pm.joinBlocks(got.blocks), pm.toMarkdown(nodes));
  const cut = pm.joinBlocks(['## Notes', 'One.', 'Two.'], { maxChars: 14 });
  assert.strictEqual(cut.truncated, true);
  assert.ok(cut.markdown.startsWith('## Notes\n\nOne.\n\n*Copied up to 14 characters.'), cut.markdown);
  assert.strictEqual(pm.joinBlocks(['a'], {}, true).truncated, true);
});
