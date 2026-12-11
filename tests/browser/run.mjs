// Browser suite for page_layout. Opens each fixture page in tests/browser/pages in headless
// Chrome, where the page loads tools/pageLayout.js, runs its scenarios and writes
// { checks: [{ name, ok, detail }] } into #out. A page that takes ?case= lists its cases when
// opened without one. With --extension it also loads the unpacked extension and runs the suites
// in tests/browser/extension against tests/browser/site, served over HTTP.
//
//   node tests/browser/run.mjs [--extension] [--only=name,name] [--jobs=N] [--verbose]
//
// Needs an installed Chrome. Set CHROME_PATH when it is not in the default place.
//
// Each extension suite starts its own Chrome and gets its own HTTP server, so --jobs of them run at
// once (4 by default), longest first. The page suites share one Chrome and run as one job beside
// them, and a suite's lines print together when it finishes. --jobs=1 runs one at a time, in list
// order, printing as it goes.
//
// Every passing suite, case and perf timing is compared with its usual time from earlier runs on
// this machine (tests/.timings/browser.json), and the run ends by listing any that were slower.
// A slow suite never fails the run.
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchChrome, serveDirectory, wait } from './lib/cdp.mjs';

const require = createRequire(import.meta.url);
const timingRules = require('../timing/timingRules.js');
const timingStore = require('../timing/timingStore.js');

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..', '..');
const argv = process.argv.slice(2);
const withExtension = argv.includes('--extension');
const verbose = argv.includes('--verbose');
const onlyArg = argv.find((a) => a.startsWith('--only='));
const only = onlyArg ? onlyArg.slice('--only='.length).split(',').filter(Boolean) : null;
// On a 12-core Mac, 4 at a time takes a full run from about 12 minutes to about 3.5, and five full
// runs in a row passed every check after the races they turned up were fixed. More than 4 barely
// helps, since the spreadsheet suite alone takes about 3 minutes.
const DEFAULT_JOBS = 4;
const jobsArg = argv.find((a) => a.startsWith('--jobs='));
const jobs = jobsArg ? Number(jobsArg.slice('--jobs='.length)) : DEFAULT_JOBS;
if (!Number.isInteger(jobs) || jobs < 1) {
  console.error('--jobs takes a whole number, 1 or more: ' + jobsArg);
  process.exit(2);
}

const PAGE_SUITES = ['scan-basics', 'field-variants', 'replay', 'dashboard', 'hidden-content', 'large-pages', 'flattener', 'perf'];
const EXTENSION_SUITES = ['feed', 'reload', 'staleCopies', 'qa', 'panel', 'applyAll', 'apiLogs', 'models', 'priceFilter', 'panelSize', 'tabRow', 'narrowLayout', 'composer', 'sidebarSync', 'picker', 'generatedFiles', 'fileView', 'pageView', 'attachedPdf', 'largeFiles', 'observe', 'noteEditor', 'tabs', 'spreadsheet', 'pageFeedback', 'clippedControls', 'debugScreenshots', 'htmlPreview', 'compactCommand', 'selectorEscape', 'threadExpand', 'selectorThreads', 'frames', 'fetchTab', 'pageGuide', 'guideMe', 'panelShortcut', 'runNotice', 'macros', 'backForward', 'pageDownload', 'video', 'bulkClick'];
const wanted = (name) => !only || only.includes(name);
const pageSuitesToRun = PAGE_SUITES.filter(wanted);
const extensionSuitesToRun = withExtension ? EXTENSION_SUITES.filter(wanted) : [];
const jobCount = (pageSuitesToRun.length ? 1 : 0) + extensionSuitesToRun.length;
const parallel = jobs > 1 && jobCount > 1;

const results = [];

// Suites run side by side take longer than alone, so a parallel run keeps its own times, and so
// does one that takes screenshots, which slow the extension suites down.
const PARALLEL_SUFFIX = parallel ? ' [parallel]' : '';
const TIMING_SUFFIX = (process.env.ABCHAT_TEST_SHOTS ? ' [screenshots]' : '') + PARALLEL_SUFFIX;
const timingStarted = Date.now();
const { history: timingHistory, note: timingNote } = timingStore.load('browser');
const timingResults = [];

function judgeTiming(key, kind, ms) {
  const result = timingRules.judgeEntry(timingHistory, { key, kind, ms }, timingStarted);
  if (result) timingResults.push(result);
  return result;
}

// In a parallel run, whatever a job prints (its result lines, a suite's own info lines, a warning
// from cdp.mjs) is held in the job's list and printed in one block when the job ends, so the lines
// of suites running at once never interleave. Outside a job, and in a run of one job at a time,
// console prints as usual.
const outputOfJob = new AsyncLocalStorage();
const printNow = {};
for (const method of ['log', 'warn', 'error']) {
  printNow[method] = console[method].bind(console);
  console[method] = (...args) => {
    const held = outputOfJob.getStore();
    if (held) held.push({ method, args });
    else printNow[method](...args);
  };
}

// timing is { kind, ms, key }, judged only when every check passed, since a failure often waits out
// a timeout or stops early. key defaults to the suite's name.
function record(name, checks, extra, timing) {
  const passed = checks.filter((c) => c.ok).length;
  const failed = checks.filter((c) => !c.ok);
  results.push({ name, passed, total: checks.length, failed });
  const judged = timing && !failed.length ? judgeTiming(timing.key || name, timing.kind, timing.ms) : null;
  const slowNote = judged && judged.slow ? '  slower than usual (usual ' + timingRules.formatMs(judged.usualMs) + ')' : '';
  const line = (failed.length ? 'FAIL ' : 'ok   ') + name.padEnd(34) + (passed + '/' + checks.length).padStart(7) + (extra ? '  ' + extra : '') + slowNote;
  console.log(line);
  failed.forEach((c) => console.log('       x ' + c.name + (c.detail !== undefined && c.detail !== '' ? '  ' + JSON.stringify(c.detail).slice(0, 400) : '')));
}

function recordError(name, message) {
  results.push({ name, passed: 0, total: 1, failed: [{ name: 'suite ran', detail: message }] });
  console.log('FAIL ' + name.padEnd(34) + '  error: ' + String(message).slice(0, 400));
}

async function readOut(chrome, session, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const text = await chrome.evaluate(session, `(document.getElementById('out') || {}).textContent || ''`);
    if (typeof text === 'string' && text) return JSON.parse(text);
    await wait(200);
  }
  throw new Error('the page wrote no result within ' + Math.round(timeoutMs / 1000) + ' s');
}

async function openPage(chrome, name, query) {
  const url = pathToFileURL(join(HERE, 'pages', name + '.html')).href + (query || '');
  const created = await chrome.send('Target.createTarget', { url });
  const targetId = created.result.targetId;
  try {
    const session = await chrome.attach(targetId);
    return await readOut(chrome, session, 120000);
  } finally {
    await chrome.send('Target.closeTarget', { targetId });
  }
}

async function runPageSuites(suites) {
  const chrome = await launchChrome();
  try {
    for (const suite of suites) {
      const started = Date.now();
      try {
        const first = await openPage(chrome, suite);
        // Timings are machine-dependent, so they are reported and never fail the run. Each one
        // named ...Ms is also compared with its usual time.
        if (first.timings) {
          const timingsForReport = Object.entries(first.timings).map(([k, v]) => k + '=' + (Array.isArray(v) ? v[0] : v)).join(' ');
          const slowTimings = Object.entries(first.timings)
            .filter(([k, v]) => /Ms$/.test(k) && Number.isFinite(Array.isArray(v) ? v[0] : v))
            .filter(([k, v]) => {
              const judged = judgeTiming(suite + '/' + k + PARALLEL_SUFFIX, 'perf', Array.isArray(v) ? v[0] : v);
              return judged && judged.slow;
            })
            .map(([k]) => k);
          console.log('info ' + suite.padEnd(34) + '         ' + timingsForReport + (slowTimings.length ? '  slower than usual (' + slowTimings.join(', ') + ')' : ''));
          continue;
        }
        if (!first.cases) {
          if (first.error) throw new Error(first.error);
          const ms = Date.now() - started;
          record(suite, first.checks || [], ms + ' ms', { kind: 'pageCase', ms, key: suite + PARALLEL_SUFFIX });
          continue;
        }
        for (const caseName of first.cases) {
          const caseStarted = Date.now();
          const out = await openPage(chrome, suite, '?case=' + encodeURIComponent(caseName));
          if (out.error) { recordError(suite + '/' + caseName, out.error); continue; }
          const ms = Date.now() - caseStarted;
          const extra = ms + ' ms' + (verbose && out.collections !== undefined ? '  lists: ' + out.collections + (out.note ? '  note: ' + out.note : '') : '');
          record(suite + '/' + caseName, out.checks || [], extra, { kind: 'pageCase', ms, key: suite + '/' + caseName + PARALLEL_SUFFIX });
        }
      } catch (err) {
        recordError(suite, err.message);
      }
    }
  } finally {
    await chrome.close();
  }
}

function siteUrlsFor(port) {
  const near = 'http://127.0.0.1:' + port;
  // The same server answers as localhost too, which some suites use as a second origin.
  const far = 'http://localhost:' + port;
  return {
    feed: near + '/feed.html',
    qa: near + '/qa.html',
    observe: near + '/observe.html',
    tabs: near + '/tabs.html',
    feedback: near + '/feedback.html',
    clipped: near + '/clipped.html',
    htmlPreview: near + '/htmlPreview.html',
    threads: near + '/threads.html',
    frames: near + '/frames.html',
    fetchTab: near + '/fetchTab.html',
    fetchTabOtherOrigin: far + '/fetchTab.html',
    feedOtherOrigin: far + '/feed.html',
    guide: near + '/guide.html',
    guideHome: near + '/guide-home.html',
    guideMenu: near + '/guide-menu.html',
    shortcut: near + '/shortcut.html',
    macros: near + '/macros.html',
    macrosDone: near + '/macros-done.html',
    macrosOrder: near + '/macros-order.html',
    backForward: near + '/back-forward.html',
    backForwardDone: near + '/back-forward-done.html',
    macrosTranscript: near + '/macros-transcript.html',
    macrosScroll: near + '/macros-scroll.html',
    macrosToggles: near + '/macros-toggles.html',
    macrosBulk: near + '/macros-bulk.html',
    macrosOtherOrigin: far + '/macros.html',
    downloads: near + '/downloads.html',
    bulkClick: near + '/bulk-click.html'
  };
}

// Each suite gets its own server, so `requests` holds only what that suite's pages asked for,
// whatever else runs beside it.
async function runExtensionSuite(suite) {
  const server = await serveDirectory(join(HERE, 'site'));
  const started = Date.now();
  try {
    const mod = await import('./extension/' + suite + '.mjs');
    const checks = await mod.run({ extPath: PROJECT_ROOT, urls: siteUrlsFor(server.port), requests: server.requests });
    const ms = Date.now() - started;
    record('extension/' + suite, checks, Math.round(ms / 1000) + ' s', { kind: 'browserSuite', ms, key: 'extension/' + suite + TIMING_SUFFIX });
  } catch (err) {
    recordError('extension/' + suite, err.stack || err.message);
  } finally {
    await server.close();
  }
}

// The median of a key's past times, or null when it has none.
function usualMsOf(key) {
  const entry = timingHistory.entries[key];
  return entry && Array.isArray(entry.samples) && entry.samples.length ? timingRules.median(entry.samples) : null;
}

// How long a job usually takes, from the first of its keys that has a history. A job with none
// counts as the longest, so a slow new suite starts early instead of running on alone at the end.
function expectedMsOf(job) {
  for (const key of job.timingKeys) {
    const ms = usualMsOf(key);
    if (ms !== null) return ms;
  }
  return Infinity;
}

async function runJob(job) {
  try {
    await job.run();
  } catch (err) {
    recordError(job.name, err.stack || err.message);
  }
}

// A parallel run starts the longest jobs first, so the short ones fill in around them and the run
// ends close to when its longest job does.
async function runJobs(jobList) {
  if (!parallel) {
    for (const job of jobList) await runJob(job);
    return;
  }
  const queue = jobList.slice().sort((a, b) => expectedMsOf(b) - expectedMsOf(a));
  printNow.log('Running ' + queue.length + ' jobs, ' + Math.min(jobs, queue.length) + ' at a time, longest first. Each prints its lines when it ends.\n');
  const worker = async () => {
    while (queue.length) {
      const job = queue.shift();
      const held = [];
      try {
        await outputOfJob.run(held, () => runJob(job));
      } finally {
        held.forEach(({ method, args }) => printNow[method](...args));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, worker));
}

(async () => {
  const jobList = [];
  if (pageSuitesToRun.length) {
    jobList.push({ name: 'page suites', run: () => runPageSuites(pageSuitesToRun), timingKeys: ['all page suites'] });
  }
  for (const suite of extensionSuitesToRun) {
    const base = 'extension/' + suite;
    jobList.push({ name: base, run: () => runExtensionSuite(suite), timingKeys: [base + TIMING_SUFFIX, base] });
  }
  await runJobs(jobList);
  const failedSuites = results.filter((r) => r.failed.length);
  const totalChecks = results.reduce((n, r) => n + r.total, 0);
  const passedChecks = results.reduce((n, r) => n + r.passed, 0);
  const runMs = Date.now() - timingStarted;
  console.log('\n' + passedChecks + '/' + totalChecks + ' checks passed in ' + results.length + ' suites, ' + timingRules.formatMs(runMs) + (parallel ? ', ' + Math.min(jobs, jobCount) + ' jobs at a time' : '') + (withExtension ? '' : ' (add --extension to run the extension suites)'));
  // In a parallel run the failures are spread through the output, so they are named again here.
  if (parallel && failedSuites.length) console.log('Failed: ' + failedSuites.map((r) => r.name).join(', '));
  // The whole run is compared only when every suite ran and passed.
  if (!only && !failedSuites.length && results.length) {
    judgeTiming((withExtension ? 'all browser suites' : 'all page suites') + TIMING_SUFFIX, 'browserRun', runMs);
  }
  try {
    timingRules.pruneHistory(timingHistory, timingStarted);
    timingStore.save('browser', timingHistory);
    if (timingNote) console.log(timingNote);
    console.log(timingRules.summaryLines(timingResults, 'Browser test timing').join('\n'));
  } catch (err) {
    console.log('Browser test timing was not recorded: ' + err.message);
  }
  process.exit(failedSuites.length ? 1 : 0);
})().catch((err) => {
  console.error(err.stack || err.message);
  process.exit(1);
});
