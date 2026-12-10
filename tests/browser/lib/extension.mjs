// Loads the unpacked extension into a fresh headless Chrome and reaches the page tools the way the
// agent does: the service worker sends runDelegatedPageTool to the tab's content scripts.
import { launchChrome, passes, wait, waitUntil } from './cdp.mjs';

export async function startWithExtension(extPath, { windowSize, preferences } = {}) {
  const chrome = await launchChrome({ windowSize, extensionDebugging: true, preferences });
  const loaded = await chrome.send('Extensions.loadUnpacked', { path: extPath });
  const extId = loaded.result && loaded.result.id;

  // The worker can restart, so look it up for every call rather than holding one session.
  async function serviceWorker() {
    for (let attempt = 0; attempt < 20; attempt++) {
      const targets = (await chrome.send('Target.getTargets')).result.targetInfos;
      const worker = targets.find((t) => t.type === 'service_worker' && t.url.indexOf(extId) !== -1);
      if (worker) return chrome.attach(worker.targetId);
      await wait(250);
    }
    return null;
  }

  async function callTool(pageUrlPrefix, tool, args, { chatId = 1, toolCallId = 'tc1' } = {}) {
    const worker = await serviceWorker();
    if (!worker) return { error: 'no service worker' };
    return chrome.evaluate(worker, `(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((t) => (t.url || '').startsWith(${JSON.stringify(pageUrlPrefix)}));
      if (!tab) return { error: 'tab not found' };
      return await new Promise((resolve) => chrome.tabs.sendMessage(tab.id, {
        action: 'runDelegatedPageTool', tool: ${JSON.stringify(tool)}, args: ${JSON.stringify(args)},
        chatId: ${JSON.stringify(chatId)}, runId: 'browser-test', toolCallId: ${JSON.stringify(toolCallId)}, iteration: 1
      }, (resp) => resolve(resp || { error: 'no response: ' + (chrome.runtime.lastError && chrome.runtime.lastError.message) })));
    })()`);
  }

  // A page target's id is its top frame's id.
  function topFrameIdOf(pageSession) {
    const attached = chrome.events.find((e) => e.method === 'Target.attachedToTarget' && e.params && e.params.sessionId === pageSession);
    return attached && attached.params.targetInfo ? attached.params.targetInfo.targetId : null;
  }

  // Every content-script world of this extension still alive in the page's top frame, oldest
  // first. An extension reload adds one and leaves the earlier ones in place until the page
  // reloads. Iframes have worlds too (content/panelShortcut.js runs in every frame), and
  // { allFrames: true } includes them, in the order they were made.
  function isolatedContextIds(pageSession, { allFrames = false } = {}) {
    const destroyed = new Set(chrome.events
      .filter((e) => e.sessionId === pageSession && e.method === 'Runtime.executionContextDestroyed')
      .map((e) => e.params.executionContextId));
    const topFrameId = allFrames ? null : topFrameIdOf(pageSession);
    return chrome.events
      .filter((e) => e.sessionId === pageSession && e.method === 'Runtime.executionContextCreated')
      .map((e) => e.params.context)
      .filter((c) => c.origin && c.origin.indexOf(extId) !== -1 && !destroyed.has(c.id))
      .filter((c) => !topFrameId || !c.auxData || !c.auxData.frameId || c.auxData.frameId === topFrameId)
      .map((c) => c.id);
  }

  // The newest of them, for reading ABChatContent directly.
  function isolatedContextId(pageSession) {
    const ids = isolatedContextIds(pageSession);
    return ids.length ? ids[ids.length - 1] : null;
  }

  // The extension's newest world in the frame `frameId` of the page.
  function frameContextId(pageSession, frameId) {
    const destroyed = new Set(chrome.events
      .filter((e) => e.sessionId === pageSession && e.method === 'Runtime.executionContextDestroyed')
      .map((e) => e.params.executionContextId));
    const ids = chrome.events
      .filter((e) => e.sessionId === pageSession && e.method === 'Runtime.executionContextCreated')
      .map((e) => e.params.context)
      .filter((c) => c.origin && c.origin.indexOf(extId) !== -1 && !destroyed.has(c.id) && c.auxData && c.auxData.frameId === frameId)
      .map((c) => c.id);
    return ids.length ? ids[ids.length - 1] : null;
  }

  return { chrome, extId, serviceWorker, callTool, isolatedContextId, isolatedContextIds, frameContextId };
}

// check records a result now. checkSoon is for state that settles after an action: it reads until
// test passes, or for `timeout` ms, and records the test on the last value read, so the value a
// check passes on is the value it reports.
export function checkList() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok: !!ok, detail: ok ? undefined : detail });
  const checkSoon = async (name, read, test, options) => {
    const value = await waitUntil(read, test, options);
    check(name, passes(test, value), value);
    return value;
  };
  return { checks, check, checkSoon };
}
