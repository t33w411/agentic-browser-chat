// panel/panelNoteExcerpt.js: the short preview of a note or clip drops Markdown heading marks, so a
// saved transcript no longer previews as "## Transcript ### Chapter 1: Water".
//
// Checked against the panel's preview before this change (flatten, then cut to 120), rebuilt in a
// scratch script: four of the five tests fail there. The cut-and-empty test passes there too, since
// that part did not change.

const test = require('node:test');
const assert = require('node:assert');

const noteExcerpt = require('../panel/panelNoteExcerpt.js');

test('heading marks at the start of a line are dropped', function () {
  assert.strictEqual(
    noteExcerpt.preview('## Transcript\n\n### Chapter 1: Water\n\n0:00 Fill a big pot with water.'),
    'Transcript Chapter 1: Water 0:00 Fill a big pot with water.'
  );
  assert.strictEqual(noteExcerpt.preview('Video player\n\n# Pasta night basics\n\nA short lesson.'), 'Video player Pasta night basics A short lesson.');
  assert.strictEqual(noteExcerpt.preview('   ###### Deep\tone'), 'Deep one', 'up to three spaces before the marks');
  assert.strictEqual(noteExcerpt.preview('#\tTabbed'), 'Tabbed');
  assert.strictEqual(noteExcerpt.preview('## Comments\r\n\r\nGreat lesson, thanks.'), 'Comments Great lesson, thanks.');
});

test('a closing run of marks goes, and an empty heading leaves nothing', function () {
  assert.strictEqual(noteExcerpt.preview('# Title #\nBody'), 'Title Body');
  assert.strictEqual(noteExcerpt.preview('## Title ##   \nBody'), 'Title Body');
  assert.strictEqual(noteExcerpt.preview('#\n## ##\nBody'), 'Body');
});

test('a "#" that is not a heading mark stays', function () {
  assert.strictEqual(noteExcerpt.preview('#hashtag and #1 priority'), '#hashtag and #1 priority');
  assert.strictEqual(noteExcerpt.preview('See issue #12'), 'See issue #12');
  assert.strictEqual(noteExcerpt.preview('# Learning C#\nNotes'), 'Learning C# Notes', 'a "#" glued to a word is not a closing mark');
  assert.strictEqual(noteExcerpt.preview('    # indented four spaces is code'), '# indented four spaces is code');
  assert.strictEqual(noteExcerpt.preview('####### seven is not a heading'), '####### seven is not a heading');
});

test('the preview is cut to 120 characters, and an empty body gives an empty string', function () {
  const long = 'word '.repeat(60);
  const preview = noteExcerpt.preview(long);
  assert.strictEqual(preview.length, 120);
  assert.ok(preview.endsWith('...'));
  assert.strictEqual(noteExcerpt.preview('Short note'), 'Short note');
  assert.strictEqual(noteExcerpt.preview(''), '');
  assert.strictEqual(noteExcerpt.preview('  \n\n  '), '');
  assert.strictEqual(noteExcerpt.preview(null), '');
});

test('a very long body is read only at its start, and still says there is more', function () {
  const huge = '## Transcript\n\n' + 'x'.repeat(500000);
  const preview = noteExcerpt.preview(huge);
  assert.ok(preview.startsWith('Transcript x'));
  assert.ok(preview.endsWith('...'));
  const sparse = 'Short start' + ' '.repeat(5000) + 'more text';
  assert.strictEqual(noteExcerpt.preview(sparse), 'Short start...', 'text past the part read still earns the "..."');
});
