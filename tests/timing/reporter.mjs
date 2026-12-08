// A node:test reporter that times every passing unit test, each test file and the whole run, and
// says which ran slower than usual. `npm test` runs it beside the spec reporter. It only reports:
// a slow test never fails the run, and an error here leaves the run's result alone.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const rules = require('./timingRules.js');
const store = require('./timingStore.js');

const TESTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = resolve(TESTS_DIR, '..');

function relativeFile(file) {
  return file ? relative(ROOT, file) : '(no file)';
}

export default async function* timingReporter(source) {
  const entries = [];
  const seenKeys = new Map();
  // The names of the tests a nested test runs inside, per file, by nesting level.
  const parentsByFile = new Map();
  let filesSeen = 0;
  let filesFailed = 0;
  let runSummary = null;
  for await (const event of source) {
    const data = event.data || {};
    if (event.type === 'test:start') {
      const parents = parentsByFile.get(data.file) || [];
      parents[data.nesting] = data.name;
      parents.length = data.nesting + 1;
      parentsByFile.set(data.file, parents);
    } else if (event.type === 'test:pass') {
      if (data.skip || data.todo || !data.details || data.details.type === 'suite') continue;
      const parents = (parentsByFile.get(data.file) || []).slice(0, data.nesting);
      const key = rules.uniqueKey(seenKeys, relativeFile(data.file) + ' > ' + parents.concat([data.name]).join(' > '));
      entries.push({ key, kind: 'unitTest', ms: data.details.duration_ms });
    } else if (event.type === 'test:summary') {
      const counts = data.counts || {};
      const failed = (counts.failed || 0) + (counts.cancelled || 0);
      if (data.file) {
        filesSeen++;
        if (failed) filesFailed++;
        else entries.push({ key: relativeFile(data.file), kind: 'unitFile', ms: data.duration_ms });
      } else {
        runSummary = { ms: data.duration_ms, failed };
      }
    }
  }
  try {
    // The run's total means something only for the whole suite: a run of one file has its own.
    const allFiles = readdirSync(TESTS_DIR).filter((name) => name.endsWith('.test.js')).length;
    if (runSummary && !runSummary.failed && !filesFailed && filesSeen === allFiles) {
      entries.push({ key: 'all unit test files', kind: 'unitRun', ms: runSummary.ms });
    }
    const { history, note } = store.load('unit');
    const now = Date.now();
    const results = entries.map((entry) => rules.judgeEntry(history, entry, now));
    rules.pruneHistory(history, now);
    store.save('unit', history);
    yield '\n' + (note ? note + '\n' : '') + rules.summaryLines(results, 'Unit test timing').join('\n') + '\n';
  } catch (err) {
    yield '\nUnit test timing was not recorded: ' + (err && err.message) + '\n';
  }
}
