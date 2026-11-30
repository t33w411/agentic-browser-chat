// Proxy for the kept screenshots store (background/debugScreenshotsImpl.js), used by the agent loop
// in the offscreen document to add pictures, and by the panel's API log viewer and settings view to
// list, read and delete them. Every call becomes a debugScreenshotsOp message to the service worker,
// which owns the database. When adding a function to the store, add it here.
(function () {
  const globalScopeForShotProxy = globalThis;
  const nsForShotProxy = globalScopeForShotProxy.ABChatShared || {};

  function sendShotOpForShotProxy(fnForOp, argsForOp) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage({ action: 'debugScreenshotsOp', fn: fnForOp, args: argsForOp || [] }, function (response) {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message || 'Kept screenshot operation failed'));
            return;
          }
          if (!response || !response.ok) {
            reject(new Error((response && response.error) || 'Kept screenshot operation failed'));
            return;
          }
          resolve(response.result);
        });
      } catch (errForOp) {
        reject(errForOp);
      }
    });
  }

  nsForShotProxy.debugScreenshots = {
    add: function (picture) { return sendShotOpForShotProxy('add', [picture]); },
    listForRun: function (runId) { return sendShotOpForShotProxy('listForRun', [runId]); },
    get: function (id) { return sendShotOpForShotProxy('get', [id]); },
    stats: function () { return sendShotOpForShotProxy('stats', []); },
    deleteRuns: function (runIds) { return sendShotOpForShotProxy('deleteRuns', [runIds]); },
    clearAll: function () { return sendShotOpForShotProxy('clearAll', []); }
  };

  globalScopeForShotProxy.ABChatShared = nsForShotProxy;
})();
