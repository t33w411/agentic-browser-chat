// What counts as a usual time for a test, and when a run is slow enough to report. Used by the
// unit test reporter (tests/timing/reporter.mjs) and the browser runner (tests/browser/run.mjs).
// Pure, so tests/timingRules.test.js can require it; tests/timing/timingStore.js reads and writes
// the history.
'use strict';

// A test is compared with the median of its last WINDOW passing runs, once it has MIN_SAMPLES.
// Slow runs are kept too: a lone slow run moves the median little, and a slowdown that lasts is
// reported for about five runs and then becomes the usual.
const WINDOW = 10;
const MIN_SAMPLES = 3;
// A test not seen for this long was renamed or removed.
const STALE_MS = 30 * 24 * 60 * 60 * 1000;
// How many slow tests the summary lists.
const LIST_LIMIT = 15;

// Slow means above both: `ratio` times the usual, and `floorMs` more than it. The floor keeps a
// 2 ms test that took 6 ms from counting, and the ratio keeps a 45 s suite that took 48 s from it.
// Set from three runs of each: the largest spread between them was 127 ms on a 1.7 s unit test.
const KINDS = {
  unitTest: { ratio: 1.5, floorMs: 200 },
  unitFile: { ratio: 1.3, floorMs: 1000 },
  unitRun: { ratio: 1.25, floorMs: 3000 },
  pageCase: { ratio: 1.5, floorMs: 500 },
  perf: { ratio: 1.5, floorMs: 50 },
  browserSuite: { ratio: 1.4, floorMs: 5000 },
  browserRun: { ratio: 1.25, floorMs: 60000 }
};

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function emptyHistory() {
  return { version: 1, entries: {} };
}

// A history read from disk, or an empty one when it is missing or not one of ours.
function normalizeHistory(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1 || !raw.entries || typeof raw.entries !== 'object') return emptyHistory();
  return raw;
}

// Judges one passing run and adds it to the history, which it changes in place. entry is
// { key, kind, ms }. Returns { key, kind, ms, usualMs, slow, learning }, or null for a time that
// is not a number. learning means the test has too few runs to compare with yet.
function judgeEntry(history, entry, now) {
  const rule = KINDS[entry.kind];
  if (!rule) throw new Error('Unknown timing kind: ' + entry.kind);
  const ms = Number(entry.ms);
  if (!Number.isFinite(ms) || ms < 0) return null;
  const previous = history.entries[entry.key];
  const samples = previous && Array.isArray(previous.samples) ? previous.samples.filter(Number.isFinite) : [];
  const learning = samples.length < MIN_SAMPLES;
  const usualMs = learning ? null : median(samples);
  const slow = !learning && ms > usualMs * rule.ratio && ms - usualMs >= rule.floorMs;
  samples.push(Math.round(ms * 10) / 10);
  history.entries[entry.key] = { kind: entry.kind, samples: samples.slice(-WINDOW), seenAt: now };
  return { key: entry.key, kind: entry.kind, ms, usualMs, slow, learning };
}

// Drops tests not seen for STALE_MS. Returns how many went.
function pruneHistory(history, now) {
  let dropped = 0;
  Object.keys(history.entries).forEach((key) => {
    const seenAt = Number(history.entries[key] && history.entries[key].seenAt);
    if (!Number.isFinite(seenAt) || now - seenAt > STALE_MS) {
      delete history.entries[key];
      dropped++;
    }
  });
  return dropped;
}

// Two tests with one name in one file would share a history, so the second gets " #2".
function uniqueKey(seen, key) {
  const count = (seen.get(key) || 0) + 1;
  seen.set(key, count);
  return count === 1 ? key : key + ' #' + count;
}

function formatMs(ms) {
  if (ms < 1000) return Math.round(ms) + ' ms';
  if (ms < 100000) return (ms / 1000).toFixed(1) + ' s';
  return Math.round(ms / 1000) + ' s';
}

function clip(text, width) {
  return text.length <= width ? text : text.slice(0, width - 3) + '...';
}

// The lines a runner prints after its own summary. results are judgeEntry's return values.
function summaryLines(results, label) {
  const judged = results.filter((r) => r && !r.learning);
  const learning = results.filter((r) => r && r.learning).length;
  const counts = judged.length + ' compared' + (learning ? ', ' + learning + ' still building a baseline' : '');
  const slow = judged.filter((r) => r.slow).sort((a, b) => (b.ms - b.usualMs) - (a.ms - a.usualMs));
  if (!slow.length) return [label + ': nothing ran slower than usual (' + counts + ').'];
  const lines = [label + ': ' + slow.length + ' ran slower than usual (' + counts + ').'];
  const shown = slow.slice(0, LIST_LIMIT);
  const width = Math.min(72, Math.max(...shown.map((r) => r.key.length)));
  shown.forEach((r) => {
    const times = r.usualMs > 0 ? (r.ms / r.usualMs).toFixed(1) + 'x' : 'was 0 ms';
    lines.push('  ' + clip(r.key, width).padEnd(width) + '  ' + formatMs(r.ms).padStart(8) + '  usual ' + formatMs(r.usualMs).padStart(8) + '  ' + times);
  });
  if (slow.length > shown.length) lines.push('  and ' + (slow.length - shown.length) + ' more');
  if (judged.length >= 20 && slow.length * 4 > judged.length) {
    lines.push('  More than a quarter ran slow, so the machine was probably busy. Run again before looking for a cause.');
  }
  return lines;
}

module.exports = { WINDOW, MIN_SAMPLES, STALE_MS, KINDS, median, emptyHistory, normalizeHistory, judgeEntry, pruneHistory, uniqueKey, formatMs, summaryLines };
