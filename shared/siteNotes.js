// Proxy for the site notes store (background/siteNotesImpl.js), used by the agent loop in the
// offscreen document and by the panel's settings view. Every call becomes a siteNotesOp message to
// the service worker, which owns the database. When adding a function to the store, add it here.
(function () {
  const globalScopeForSiteNotesProxy = globalThis;
  const nsForSiteNotesProxy = globalScopeForSiteNotesProxy.ABChatShared || {};

  function sendSiteNotesOpForSiteNotesProxy(fnForOp, argsForOp) {
    return new Promise(function (resolve, reject) {
      try {
        chrome.runtime.sendMessage({ action: 'siteNotesOp', fn: fnForOp, args: argsForOp || [] }, function (response) {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message || 'Site notes operation failed'));
            return;
          }
          if (!response || !response.ok) {
            reject(new Error((response && response.error) || 'Site notes operation failed'));
            return;
          }
          resolve(response.result);
        });
      } catch (errForOp) {
        reject(errForOp);
      }
    });
  }

  nsForSiteNotesProxy.siteNotes = {
    recordStep: function (observed, after) { return sendSiteNotesOpForSiteNotesProxy('recordStep', [observed, after || null]); },
    getNote: function (origin, path) { return sendSiteNotesOpForSiteNotesProxy('getNote', [origin, path]); },
    listSites: function (limit, offset) { return sendSiteNotesOpForSiteNotesProxy('listSites', [limit, offset]); },
    deleteSite: function (origin) { return sendSiteNotesOpForSiteNotesProxy('deleteSite', [origin]); },
    clearAll: function () { return sendSiteNotesOpForSiteNotesProxy('clearAll', []); }
  };

  globalScopeForSiteNotesProxy.ABChatShared = nsForSiteNotesProxy;
})();
