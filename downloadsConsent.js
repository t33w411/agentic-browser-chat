(function () {
  // The downloads permission's consent window, opened by background/downloadSaver.js. Allow asks
  // Chrome for the permission, which needs this click: chrome.permissions.request only works during
  // a user gesture in an extension page. The answer is written before the window closes, since the
  // worker is waiting on abchatDownloadsAnswerTs. A no is remembered in abchatDownloadsDeclined, so
  // the window does not open on every save; closing the window answers for that save only.
  var DECLINED_KEY_FOR_DOWNLOADS_CONSENT = 'abchatDownloadsDeclined';
  var ANSWER_TS_KEY_FOR_DOWNLOADS_CONSENT = 'abchatDownloadsAnswerTs';
  var PERMISSION_FOR_DOWNLOADS_CONSENT = { permissions: ['downloads'] };

  var allowBtnForDownloadsConsent = document.getElementById('downloads-allow-btn');
  var declineBtnForDownloadsConsent = document.getElementById('downloads-decline-btn');
  var statusElForDownloadsConsent = document.getElementById('downloads-status');

  function setStatusForDownloadsConsent(textForStatus) {
    if (statusElForDownloadsConsent) statusElForDownloadsConsent.textContent = textForStatus || '';
  }

  function answerAndCloseForDownloadsConsent(declinedForAnswer) {
    var payloadForAnswer = {};
    payloadForAnswer[DECLINED_KEY_FOR_DOWNLOADS_CONSENT] = declinedForAnswer === true;
    payloadForAnswer[ANSWER_TS_KEY_FOR_DOWNLOADS_CONSENT] = Date.now();
    try {
      chrome.storage.local.set(payloadForAnswer, function () {
        void chrome.runtime.lastError;
        window.close();
      });
    } catch (errForAnswer) {
      window.close();
    }
  }

  if (allowBtnForDownloadsConsent) {
    allowBtnForDownloadsConsent.addEventListener('click', function () {
      allowBtnForDownloadsConsent.disabled = true;
      setStatusForDownloadsConsent('Waiting for Chrome...');
      try {
        chrome.permissions.request(PERMISSION_FOR_DOWNLOADS_CONSENT, function (grantedForRequest) {
          if (chrome.runtime.lastError) {
            allowBtnForDownloadsConsent.disabled = false;
            setStatusForDownloadsConsent('Chrome could not ask: ' + chrome.runtime.lastError.message);
            return;
          }
          answerAndCloseForDownloadsConsent(grantedForRequest !== true);
        });
      } catch (errForRequest) {
        allowBtnForDownloadsConsent.disabled = false;
        setStatusForDownloadsConsent('Chrome could not ask: ' + ((errForRequest && errForRequest.message) || 'unknown error'));
      }
    });
  }

  if (declineBtnForDownloadsConsent) {
    declineBtnForDownloadsConsent.addEventListener('click', function () {
      answerAndCloseForDownloadsConsent(true);
    });
  }

  try {
    chrome.permissions.contains(PERMISSION_FOR_DOWNLOADS_CONSENT, function (heldForCheck) {
      if (chrome.runtime.lastError || !heldForCheck) return;
      setStatusForDownloadsConsent('The extension can already save to Downloads.');
      if (allowBtnForDownloadsConsent) allowBtnForDownloadsConsent.textContent = 'Keep allowed';
    });
  } catch (errForCheck) {
    /* ignore */
  }
})();
