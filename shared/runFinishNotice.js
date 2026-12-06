// Whether an agent run that just ended gets a system notification, what it says, and the toolbar
// badge that counts chats with a result the user has not seen. Pure: the service worker gathers how
// the run ended and where the user is looking, and does what these return.
(function () {
  const globalScopeForRunFinishNotice = globalThis;
  const nsForRunFinishNotice = globalScopeForRunFinishNotice.ABChatShared || {};

  const NOTICE_ID_PREFIX_FOR_RUN_FINISH_NOTICE = 'abchat-run-';
  const MAX_TITLE_CHARS_FOR_RUN_FINISH_NOTICE = 80;
  const MAX_ERROR_CHARS_FOR_RUN_FINISH_NOTICE = 120;
  // Bounds the unseen map in session storage and the existence check the worker runs over it.
  const MAX_UNSEEN_CHATS_FOR_RUN_FINISH_NOTICE = 50;

  // 'finished', 'waiting', 'stopped' or 'failed'. '' means no notification: the user pressed Stop,
  // so they were there.
  function outcomeOfForRunFinishNotice(reportForOutcome) {
    const reportForCheck = reportForOutcome || {};
    if (reportForCheck.stopReason === 'user') return '';
    if (reportForCheck.failed === true) return 'failed';
    if (reportForCheck.stopReason) return 'stopped';
    if (reportForCheck.awaitingUser === true) return 'waiting';
    return 'finished';
  }

  // True when the panel shows this chat's messages in the Chrome window in front, or, for a run that
  // ended on a guide step, when the tab showing the step is in front: the step is what the user
  // acts on, and Guide me keeps the panel closed while it shows. Anything the worker could not read
  // counts as not watching, so a doubt ends in a notification, not silence.
  function isWatchingForRunFinishNotice(viewForWatching, chatIdForWatching, stepTabIdForWatching) {
    const viewForCheck = viewForWatching || {};
    if (viewForCheck.chromeFocused !== true) return false;
    if (typeof stepTabIdForWatching === 'number' && viewForCheck.activeTabId === stepTabIdForWatching) return true;
    if (viewForCheck.panelOpen !== true) return false;
    if (viewForCheck.activeTabCanShowPanel !== true) return false;
    // A tab the panel never left holds no stored value, and the panel starts on Chats.
    if ((viewForCheck.panelTab || 'chats') !== 'chats') return false;
    if (viewForCheck.activeChatId == null) return false;
    if (Number(viewForCheck.activeChatId) !== Number(chatIdForWatching)) return false;
    // Reduced mode shows one pane, and the list pane hides the messages.
    if ((viewForCheck.mode || 'reduced') === 'reduced' && viewForCheck.paneChats === 'list') return false;
    return true;
  }

  function clipForRunFinishNotice(textForClip, maxCharsForClip) {
    const flatForClip = String(textForClip == null ? '' : textForClip).replace(/\s+/g, ' ').trim();
    if (flatForClip.length <= maxCharsForClip) return flatForClip;
    return flatForClip.slice(0, maxCharsForClip - 3).trimEnd() + '...';
  }

  function stoppedLineForRunFinishNotice(stopReasonForLine, stopLimitForLine, timeoutMsForLine) {
    const limitForLine = Number(stopLimitForLine) || 0;
    if (stopReasonForLine === 'total') {
      const minutesForLine = Math.round((Number(timeoutMsForLine) || 0) / 60000);
      return minutesForLine > 0
        ? 'Stopped: hit the ' + minutesForLine + '-minute time limit.'
        : 'Stopped: hit the time limit.';
    }
    if (stopReasonForLine === 'stream') return 'Stopped: the model stopped responding.';
    if (stopReasonForLine === 'tool') return 'Stopped: a tool took too long.';
    if (stopReasonForLine === 'iteration-limit') {
      return limitForLine > 0 ? 'Stopped: reached the ' + limitForLine + '-step limit.' : 'Stopped: reached the step limit.';
    }
    if (stopReasonForLine === 'tool-call-limit') {
      return limitForLine > 0 ? 'Stopped: reached the ' + limitForLine + '-tool limit.' : 'Stopped: reached the tool limit.';
    }
    if (stopReasonForLine === 'no-progress') return 'Stopped: recent steps were not making progress.';
    if (stopReasonForLine === 'repeated-tools') return 'Stopped: it kept repeating the same steps.';
    return 'Stopped before finishing.';
  }

  // { title, message }. The title is the chat's title and the message says how the run ended. The
  // reply itself is left out: the agent reads signed-in pages, and macOS shows notification text on
  // the lock screen and keeps it in Notification Center.
  function buildNoticeForRunFinishNotice(inputForNotice) {
    const inputForBuild = inputForNotice || {};
    const titleForNotice = clipForRunFinishNotice(inputForBuild.chatTitle, MAX_TITLE_CHARS_FOR_RUN_FINISH_NOTICE) || 'New chat';
    let messageForNotice = 'Finished. Click to see the reply.';
    if (inputForBuild.outcome === 'waiting') {
      messageForNotice = inputForBuild.guideStep === true ? 'A step is waiting for you on the page.' : 'Waiting for your answer.';
    } else if (inputForBuild.outcome === 'stopped') {
      messageForNotice = stoppedLineForRunFinishNotice(inputForBuild.stopReason, inputForBuild.stopLimit, inputForBuild.timeoutMs);
    } else if (inputForBuild.outcome === 'failed') {
      const errorForNotice = clipForRunFinishNotice(inputForBuild.errorText, MAX_ERROR_CHARS_FOR_RUN_FINISH_NOTICE);
      messageForNotice = errorForNotice ? 'Failed: ' + errorForNotice : 'Failed.';
    }
    return { title: titleForNotice, message: messageForNotice };
  }

  // One notification per chat, so a second run in the same chat replaces the first.
  function noticeIdForRunFinishNotice(chatIdForNoticeId) {
    return NOTICE_ID_PREFIX_FOR_RUN_FINISH_NOTICE + String(Number(chatIdForNoticeId));
  }

  function chatIdFromNoticeIdForRunFinishNotice(noticeIdForParse) {
    const idForParse = String(noticeIdForParse == null ? '' : noticeIdForParse);
    if (idForParse.indexOf(NOTICE_ID_PREFIX_FOR_RUN_FINISH_NOTICE) !== 0) return null;
    const restForParse = idForParse.slice(NOTICE_ID_PREFIX_FOR_RUN_FINISH_NOTICE.length);
    if (!/^\d+$/.test(restForParse)) return null;
    return Number(restForParse);
  }

  function badgeTextForRunFinishNotice(countForBadge) {
    const numberForBadge = Number(countForBadge) || 0;
    if (numberForBadge <= 0) return '';
    if (numberForBadge > 99) return '99+';
    return String(numberForBadge);
  }

  // The unseen map is { [chatId]: { tabId, stepTabId, at } }, stepTabId only for a run that ended
  // on a guide step. Both helpers return a new map, or null when the
  // map would not change, so the caller can skip the write.
  function addUnseenForRunFinishNotice(mapForAdd, chatIdForAdd, entryForAdd) {
    const nextForAdd = Object.assign({}, mapForAdd || {});
    nextForAdd[String(Number(chatIdForAdd))] = {
      tabId: entryForAdd && typeof entryForAdd.tabId === 'number' ? entryForAdd.tabId : null,
      stepTabId: entryForAdd && typeof entryForAdd.stepTabId === 'number' ? entryForAdd.stepTabId : null,
      at: entryForAdd && typeof entryForAdd.at === 'number' ? entryForAdd.at : 0
    };
    const keysForAdd = Object.keys(nextForAdd);
    if (keysForAdd.length > MAX_UNSEEN_CHATS_FOR_RUN_FINISH_NOTICE) {
      keysForAdd
        .sort(function (aForSort, bForSort) { return (nextForAdd[aForSort].at || 0) - (nextForAdd[bForSort].at || 0); })
        .slice(0, keysForAdd.length - MAX_UNSEEN_CHATS_FOR_RUN_FINISH_NOTICE)
        .forEach(function (keyForDrop) { delete nextForAdd[keyForDrop]; });
    }
    return nextForAdd;
  }

  function removeUnseenForRunFinishNotice(mapForRemove, chatIdsForRemove) {
    const currentForRemove = mapForRemove || {};
    const nextForRemove = Object.assign({}, currentForRemove);
    let changedForRemove = false;
    (Array.isArray(chatIdsForRemove) ? chatIdsForRemove : [chatIdsForRemove]).forEach(function (idForRemove) {
      const keyForRemove = String(Number(idForRemove));
      if (Object.prototype.hasOwnProperty.call(nextForRemove, keyForRemove)) {
        delete nextForRemove[keyForRemove];
        changedForRemove = true;
      }
    });
    return changedForRemove ? nextForRemove : null;
  }

  nsForRunFinishNotice.runFinishNotice = {
    outcomeOf: outcomeOfForRunFinishNotice,
    isWatching: isWatchingForRunFinishNotice,
    buildNotice: buildNoticeForRunFinishNotice,
    noticeId: noticeIdForRunFinishNotice,
    chatIdFromNoticeId: chatIdFromNoticeIdForRunFinishNotice,
    badgeText: badgeTextForRunFinishNotice,
    addUnseen: addUnseenForRunFinishNotice,
    removeUnseen: removeUnseenForRunFinishNotice,
    maxUnseenChats: MAX_UNSEEN_CHATS_FOR_RUN_FINISH_NOTICE
  };
  globalScopeForRunFinishNotice.ABChatShared = nsForRunFinishNotice;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForRunFinishNotice.runFinishNotice;
  }
})();
