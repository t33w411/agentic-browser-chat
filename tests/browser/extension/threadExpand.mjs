// page_read's collapsed summary, its expand option and find_text's hidden matches, through the real
// content scripts on site/threads.html, a copy of the shapes the three sites use: new Reddit's "3
// more replies" in a partial that swaps itself for the replies, YouTube's threads that fetch replies
// only once their loading row is in view, and Gmail's "Expand all", which answers mousedown only.
// The page also holds buttons a read must never click: "Load more", "Show 5 new posts", "Reply", a
// menu button, an already open one, one in the site navigation and a link to another page.
//
// Checked against the code before this change, where a read reported nothing collapsed, clicked
// nothing and find_text skipped hidden text: every check but the trap ones fails there. The stop case
// was checked against a content/main.js that gave page_read no stop switch: the read ran on to its
// 30-click limit after the stop.
import { wait } from '../lib/cdp.mjs';
import { checkList, startWithExtension } from '../lib/extension.mjs';

const brief = (r) => (r ? { ok: r.ok, error: r.error, count: r.count, expanded: r.expanded, collapsed: r.collapsed, length: r.text ? r.text.length : undefined } : r);

export async function run({ extPath, urls }) {
  const pageUrl = urls.threads;
  const manyUrl = urls.threads + '?many=45';
  const { checks, check } = checkList();
  const ext = await startWithExtension(extPath, { windowSize: '1280,900' });
  const { chrome } = ext;
  try {
    const created = await chrome.send('Target.createTarget', { url: pageUrl });
    await wait(4000);
    const page = await chrome.attach(created.result.targetId);
    const read = (args) => ext.callTool(pageUrl, 'page_read', args);

    // The user is reading a paragraph below the Reddit and Gmail parts, 200px from the top.
    await chrome.evaluate(page, `(window.scrollTo(0, document.getElementById('anchor-para').getBoundingClientRect().top + scrollY - 200), true)`);
    const anchorTop = () => chrome.evaluate(page, `Math.round(document.getElementById('anchor-para').getBoundingClientRect().top)`);
    const topBefore = await anchorTop();

    const plain = await read({ mode: 'content' });
    const plainState = await chrome.evaluate(page, `({ clicks: window.__clicks, traps: window.__traps.slice() })`);
    check('a plain read counts the five closed buttons, "Expand all" first, and clicks nothing',
      plain && plain.ok && plain.collapsed && plain.collapsed.count === 5 && plain.collapsed.labels[0] === 'Expand all' &&
      plain.collapsed.labels.indexOf('3 more replies') !== -1 && plain.collapsed.labels.indexOf('4 replies') !== -1 &&
      !plain.expanded && plainState.clicks === 0 && plainState.traps.length === 0,
      { plain: brief(plain), plainState });
    check('a plain read has the collapsed reply that is in the page, and none of the replies that are not',
      plain && /collapsed-secret-phrase/.test(plain.text) && !/YouTube reply|Reddit reply|Older message/.test(plain.text),
      brief(plain));

    const hiddenHit = await read({ mode: 'find_text', query: 'collapsed-secret-phrase' });
    const hiddenMatch = hiddenHit && hiddenHit.matches && hiddenHit.matches[0];
    check('find_text finds text in a collapsed reply, marked hidden and with no ref',
      hiddenHit && hiddenHit.ok && hiddenHit.count === 1 && hiddenMatch && hiddenMatch.hidden === true && hiddenMatch.ref == null &&
      hiddenHit.collapsed && hiddenHit.collapsed.count === 5,
      hiddenHit);
    const optionHit = await read({ mode: 'find_text', query: 'collapsed-secret-option' });
    check('find_text does not report the options of a closed dropdown', optionHit && optionHit.ok && optionHit.count === 0, optionHit);

    // A fixed dialog over the middle of the window, as YouTube's cookie notice is. The element at the
    // window's centre is then the dialog, which never moves, and a view put back by it was left
    // 165px off on YouTube.
    await chrome.evaluate(page, `(document.body.insertAdjacentHTML('beforeend', '<div id="fixed-notice" style="position: fixed; left: 25%; right: 25%; top: 10%; bottom: 10%; background: #fff; border: 1px solid #999;">Before you continue</div>'), true)`);
    const started = Date.now();
    const expanded = await read({ mode: 'content', expand: true });
    const expandMs = Date.now() - started;
    const after = await chrome.evaluate(page, `({ clicks: window.__clicks, traps: window.__traps.slice(), href: location.href })`);
    const topAfter = await anchorTop();
    const ytReplies = expanded && expanded.text ? (expanded.text.match(/YouTube reply \d\.\d text/g) || []).length : 0;
    const redditReplies = expanded && expanded.text ? (expanded.text.match(/Reddit reply \d text/g) || []).length : 0;
    check('expand opens all three kinds in two passes: Expand all, the Reddit partial, three threads and their "Show more replies"',
      expanded && expanded.ok && expanded.expanded && expanded.expanded.clicked === 8 && expanded.expanded.passes === 2 &&
      !expanded.expanded.stopped && after.clicks === 8,
      { expanded: brief(expanded), clicks: after.clicks });
    check('the expanded read holds every reply, the Reddit replies and the older Gmail messages, and nothing is left collapsed',
      ytReplies === 12 && redditReplies === 3 && /Older message one body/.test(expanded.text) && !expanded.collapsed,
      { ytReplies, redditReplies, collapsed: expanded && expanded.collapsed });
    check('expand clicks none of the traps and stays on the page',
      after.traps.length === 0 && after.href === pageUrl, after);
    check('the paragraph the user was reading is back where it was, though replies opened above it',
      Math.abs(topAfter - topBefore) <= 2, { topBefore, topAfter });
    check('the expanding read took under 10 s', expandMs < 10000, expandMs);

    const again = await read({ mode: 'content', expand: true });
    check('a second expanding read finds nothing to click', again && again.ok && again.expanded && again.expanded.clicked === 0 && again.expanded.passes === 0, brief(again));

    // find_text with expand searches the replies it opened.
    await chrome.evaluate(page, `(location.reload(), true)`);
    await wait(3000);
    const findBefore = await read({ mode: 'find_text', query: 'YouTube reply 2.3' });
    const findExpanded = await read({ mode: 'find_text', query: 'YouTube reply 2.3', expand: true });
    check('find_text with expand finds a reply that loads only after two clicks',
      findBefore && findBefore.count === 0 && findExpanded && findExpanded.count === 1 && !findExpanded.matches[0].hidden &&
      findExpanded.expanded && findExpanded.expanded.clicked === 8,
      { findBefore: brief(findBefore), findExpanded: findExpanded && { count: findExpanded.count, matches: findExpanded.matches, expanded: findExpanded.expanded } });

    // The limits: 45 buttons, 30 clicked, 15 still counted.
    await chrome.evaluate(page, `(location.href = ${JSON.stringify(manyUrl)}, true)`);
    await wait(3000);
    const readMany = (args) => ext.callTool(manyUrl, 'page_read', args);
    const capped = await readMany({ mode: 'content', expand: true });
    const cappedClicks = await chrome.evaluate(page, `window.__clicks`);
    check('a read stops at 30 clicks and counts the 15 buttons it left',
      capped && capped.ok && capped.expanded && capped.expanded.clicked === 30 && capped.expanded.stopped === 'click_limit' &&
      capped.collapsed && capped.collapsed.count === 15 && cappedClicks === 30,
      { capped: brief(capped), cappedClicks });

    // A stop passed on by the worker ends the clicking.
    await chrome.evaluate(page, `(location.reload(), true)`);
    await wait(3000);
    const pending = readMany({ mode: 'content', expand: true });
    await wait(1200);
    const stopAt = Date.now();
    const worker = await ext.serviceWorker();
    const stopSentTo = await chrome.evaluate(worker, `(async () => {
      const tab = (await chrome.tabs.query({})).find((t) => (t.url || '').startsWith(${JSON.stringify(manyUrl)}));
      return forwardPageToolCancelForServiceWorker(1, 'browser-test', [tab.id]);
    })()`);
    const stopped = await pending;
    const stopMs = Date.now() - stopAt;
    const stoppedClicks = await chrome.evaluate(page, `window.__clicks`);
    check('a stop passed on by the worker ends an expanding read between clicks, and it reads nothing after',
      Array.isArray(stopSentTo) && stopSentTo.length === 1 && stopped && stopped.ok === false && /Cancelled/.test(stopped.error || '') &&
      !stopped.text && stopped.expanded && stopped.expanded.stopped === 'cancelled' &&
      stopped.expanded.clicked < 30 && stoppedClicks === stopped.expanded.clicked && stopMs < 2000,
      { stopped: brief(stopped), stopSentTo, stopMs, stoppedClicks });
  } finally {
    await chrome.close();
  }
  return checks;
}
