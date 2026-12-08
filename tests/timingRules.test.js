// The timing rules behind the slower-than-usual report from `npm test` and the browser runner.
// Checked against deliberately broken copies of the rules: judging by the mean instead of the median
// fails the outlier test, dropping the floor fails the small-test test, and a window of 3 fails the
// lasting-slowdown test.
'use strict';

const test = require('node:test');
const assert = require('node:assert');
const rules = require('./timing/timingRules.js');

const NOW = Date.UTC(2026, 11, 7);
const DAY = 24 * 60 * 60 * 1000;

function historyWith(key, kind, samples, seenAt) {
  const history = rules.emptyHistory();
  history.entries[key] = { kind, samples: samples.slice(), seenAt: seenAt === undefined ? NOW : seenAt };
  return history;
}

test('a test is not judged until it has three passing runs, and each run is kept', function () {
  const history = rules.emptyHistory();
  const first = rules.judgeEntry(history, { key: 'a', kind: 'unitTest', ms: 10 }, NOW);
  rules.judgeEntry(history, { key: 'a', kind: 'unitTest', ms: 11 }, NOW);
  const third = rules.judgeEntry(history, { key: 'a', kind: 'unitTest', ms: 5000 }, NOW);
  assert.strictEqual(first.learning, true);
  assert.strictEqual(third.learning, true, 'two earlier runs are too few to compare with');
  assert.strictEqual(third.slow, false);
  const fourth = rules.judgeEntry(history, { key: 'a', kind: 'unitTest', ms: 12 }, NOW);
  assert.strictEqual(fourth.learning, false);
  assert.deepStrictEqual(history.entries.a.samples, [10, 11, 5000, 12]);
});

test('slow means both several times the usual and a real number of milliseconds more', function () {
  const small = historyWith('small', 'unitTest', [5, 5, 5]);
  assert.strictEqual(rules.judgeEntry(small, { key: 'small', kind: 'unitTest', ms: 150 }, NOW).slow, false, '30 times as long, but only 145 ms more');
  const smallAgain = historyWith('small', 'unitTest', [5, 5, 5]);
  assert.strictEqual(rules.judgeEntry(smallAgain, { key: 'small', kind: 'unitTest', ms: 300 }, NOW).slow, true);
  const large = historyWith('large', 'unitTest', [2000, 2000, 2000]);
  assert.strictEqual(rules.judgeEntry(large, { key: 'large', kind: 'unitTest', ms: 2900 }, NOW).slow, false, '900 ms more, but under 1.5 times');
  const largeAgain = historyWith('large', 'unitTest', [2000, 2000, 2000]);
  assert.strictEqual(rules.judgeEntry(largeAgain, { key: 'large', kind: 'unitTest', ms: 3100 }, NOW).slow, true);
});

test('one slow run among the usual ones does not move the usual time', function () {
  const history = historyWith('a', 'unitTest', [100, 100, 100, 9000]);
  const result = rules.judgeEntry(history, { key: 'a', kind: 'unitTest', ms: 400 }, NOW);
  assert.strictEqual(result.usualMs, 100);
  assert.strictEqual(result.slow, true);
});

test('a slowdown that lasts is reported for five runs, then becomes the usual', function () {
  const history = historyWith('a', 'browserSuite', [40000, 40000, 40000, 40000, 40000, 40000, 40000, 40000, 40000, 40000]);
  const slowRuns = [];
  for (let run = 1; run <= 9; run++) {
    if (rules.judgeEntry(history, { key: 'a', kind: 'browserSuite', ms: 80000 }, NOW).slow) slowRuns.push(run);
  }
  // From the sixth run the usual is halfway between the old and the new time.
  assert.deepStrictEqual(slowRuns, [1, 2, 3, 4, 5]);
  assert.strictEqual(history.entries.a.samples.length, rules.WINDOW);
});

test('each kind has its own limits, and an unknown kind is refused', function () {
  const suite = historyWith('s', 'browserSuite', [45000, 45000, 45000]);
  assert.strictEqual(rules.judgeEntry(suite, { key: 's', kind: 'browserSuite', ms: 48000 }, NOW).slow, false);
  assert.throws(() => rules.judgeEntry(rules.emptyHistory(), { key: 'x', kind: 'nope', ms: 1 }, NOW), /Unknown timing kind/);
  assert.strictEqual(rules.judgeEntry(rules.emptyHistory(), { key: 'x', kind: 'unitTest', ms: NaN }, NOW), null);
});

test('a test not seen for 30 days is dropped, and one seen recently stays', function () {
  const history = rules.emptyHistory();
  history.entries.old = { kind: 'unitTest', samples: [1], seenAt: NOW - 31 * DAY };
  history.entries.recent = { kind: 'unitTest', samples: [1], seenAt: NOW - 2 * DAY };
  assert.strictEqual(rules.pruneHistory(history, NOW), 1);
  assert.deepStrictEqual(Object.keys(history.entries), ['recent']);
});

test('two tests with one name keep separate histories', function () {
  const seen = new Map();
  assert.deepStrictEqual(['t', 't', 'u', 't'].map((k) => rules.uniqueKey(seen, k)), ['t', 't #2', 'u', 't #3']);
});

test('a history that is not ours starts empty', function () {
  assert.deepStrictEqual(rules.normalizeHistory({ version: 2, entries: {} }), rules.emptyHistory());
  assert.deepStrictEqual(rules.normalizeHistory(null), rules.emptyHistory());
});

test('the summary is one line when nothing is slow, and lists the slow ones by time added', function () {
  const quiet = [{ key: 'a', ms: 10, usualMs: 10, slow: false, learning: false }, { key: 'b', ms: 5, usualMs: null, slow: false, learning: true }];
  assert.deepStrictEqual(rules.summaryLines(quiet, 'Unit test timing'), ['Unit test timing: nothing ran slower than usual (1 compared, 1 still building a baseline).']);
  const slow = [
    { key: 'small', ms: 400, usualMs: 100, slow: true, learning: false },
    { key: 'large', ms: 9000, usualMs: 4000, slow: true, learning: false }
  ];
  const lines = rules.summaryLines(slow, 'Unit test timing');
  assert.strictEqual(lines[0], 'Unit test timing: 2 ran slower than usual (2 compared).');
  assert.match(lines[1], /^ {2}large +9\.0 s +usual +4\.0 s +2\.3x$/);
  assert.match(lines[2], /^ {2}small +400 ms +usual +100 ms +4\.0x$/);
});

test('when most tests ran slow, the summary says the machine was probably busy', function () {
  const results = [];
  for (let i = 0; i < 20; i++) results.push({ key: 't' + i, ms: 900, usualMs: 100, slow: i < 6, learning: false });
  const lines = rules.summaryLines(results, 'Unit test timing');
  assert.match(lines[lines.length - 1], /machine was probably busy/);
  const fewer = results.map((r, i) => Object.assign({}, r, { slow: i < 4 }));
  assert.doesNotMatch(rules.summaryLines(fewer, 'Unit test timing').join('\n'), /busy/);
});
