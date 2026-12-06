(function () {
  const globalScopeForStorage = globalThis;
  const existingNamespaceForStorage = globalScopeForStorage.ABChatShared || {};
  const toolRegistryForStorage = existingNamespaceForStorage.toolRegistry;

  const storageKeysForStorage = {
    settings: "abchatSettings",
    lastCopyMeta: "abchatLastCopyMeta"
  };

  // Every setting shares one chrome.storage.sync item, which Chrome caps at 8,192 bytes. The two
  // free-text profile fields are the only ones that can grow, so they are capped well inside that
  // budget: 2 x 2,500 chars leaves room for the rest of the object plus JSON/UTF-8 expansion.
  const MAX_PROFILE_TEXT_CHARS_FOR_STORAGE = 2500;

  function clampProfileTextForStorage(valueForStorage) {
    const textForStorage = typeof valueForStorage === "string" ? valueForStorage : "";
    if (textForStorage.length <= MAX_PROFILE_TEXT_CHARS_FOR_STORAGE) {
      return textForStorage;
    }
    return textForStorage.slice(0, MAX_PROFILE_TEXT_CHARS_FOR_STORAGE);
  }

  function getDefaultSettingsForStorage() {
    const enabledToolsFromRegistryForStorage = toolRegistryForStorage
      ? toolRegistryForStorage.getDefaultEnabledMap()
      : {};

    return {
      enabledTools: enabledToolsFromRegistryForStorage,
      aboutUser: "",
      aboutUserUpdatedAt: 0,
      aboutUserEnabled: true,
      agentRules: "",
      agentRulesUpdatedAt: 0,
      agentRulesEnabled: true,
      toastDurationMs: 1700,
      deleteChatsOlderThanDays: null,
      // Clips are page grabs kept for reuse. Unlike chats there is no "never": the sweep
      // always runs, capped at 30 days, and starred clips are what survives it.
      deleteClipsOlderThanDays: 7,
      alertSound: true,
      // A system notification when an agent run ends while the user is not looking at its chat.
      // Read by the service worker (shared/runFinishNotice.js holds the rules).
      notifyRunFinished: true,
      reminderLeadTime: 15,
      sendPageContext: true,
      // Claude models only: the tools and system prompt stay in the provider's cache for an hour
      // instead of five minutes. Sent to the agent loop as agentRunStart's longPromptCache.
      longPromptCache: true,
      // Site notes: record what worked on a site and hand it to the agent on its next visit.
      // Sent to the agent loop as agentRunStart's learnSiteNotes.
      learnSiteNotes: true,
      // Keep each screenshot an agent run takes, and each look with refs drawn on it, in the
      // ABChatDebugScreenshots store for the API log viewer. Off by default: a screenshot holds
      // whatever was on the page. Sent to the agent loop as agentRunStart's keepScreenshots, and
      // read again by the store at each write.
      keepDebugScreenshots: false,
      ttsEngine: "browser",
      // Tips in the empty chat state (panel/panelHints.js). Fixes shown under an error notice ignore
      // it: someone who turns tips off still needs to know how to get past an error.
      showTips: true,
      // The keyboard shortcut that opens and closes the panel, one value per platform.
      panelShortcut: mergePanelShortcutForStorage(null, null)
    };
  }

  // shared/panelShortcutRules.js decides what a shortcut value may be, and every script list that
  // loads this file loads that one first. Without it a merge keeps what was stored, so a save from
  // such a context cannot wipe the user's shortcut.
  function mergePanelShortcutForStorage(baseValueForMerge, patchValueForMerge) {
    const rulesForMerge = globalScopeForStorage.ABChatPanelShortcutRules;
    if (!rulesForMerge) {
      return baseValueForMerge && typeof baseValueForMerge === "object" ? baseValueForMerge : {};
    }
    return rulesForMerge.mergeStored(baseValueForMerge, patchValueForMerge);
  }

  function getSyncStoreForStorage() {
    if (!chrome || !chrome.storage || !chrome.storage.sync) {
      return null;
    }
    return chrome.storage.sync;
  }

  function getLocalStoreForStorage() {
    if (!chrome || !chrome.storage || !chrome.storage.local) {
      return null;
    }
    return chrome.storage.local;
  }

  function getFromStoreForStorage(storeForStorage, keyForStorage) {
    return new Promise((resolveForStorage) => {
      if (!storeForStorage) {
        resolveForStorage(null);
        return;
      }

      storeForStorage.get([keyForStorage], (resultForStorage) => {
        resolveForStorage(resultForStorage ? resultForStorage[keyForStorage] : null);
      });
    });
  }

  function setToStoreForStorage(storeForStorage, keyForStorage, valueForStorage) {
    return new Promise((resolveForStorage) => {
      if (!storeForStorage) {
        resolveForStorage({ ok: false, error: "Storage is unavailable." });
        return;
      }

      storeForStorage.set({ [keyForStorage]: valueForStorage }, () => {
        const lastErrorForStorage = chrome.runtime.lastError;
        resolveForStorage({
          ok: !lastErrorForStorage,
          error: lastErrorForStorage ? lastErrorForStorage.message || "Storage write failed." : ""
        });
      });
    });
  }

  function removeFromStoreForStorage(storeForStorage, keyForStorage) {
    return new Promise((resolveForStorage) => {
      if (!storeForStorage) {
        resolveForStorage(false);
        return;
      }

      storeForStorage.remove([keyForStorage], () => {
        resolveForStorage(!chrome.runtime.lastError);
      });
    });
  }

  // Text plus an updatedAt token used for cross-tab stale-save detection. The timestamp moves only
  // when the text itself changes, so writing an unrelated setting (an enabled toggle, say) never
  // looks like an edit to another tab holding unsaved changes.
  function mergeProfileTextForStorage(
    baseSettingsForMerge,
    patchSettingsForMerge,
    textKeyForMerge,
    timestampKeyForMerge
  ) {
    const baseTextForMerge = clampProfileTextForStorage(baseSettingsForMerge[textKeyForMerge]);
    const baseTimestampForMerge =
      typeof baseSettingsForMerge[timestampKeyForMerge] === "number"
        ? baseSettingsForMerge[timestampKeyForMerge]
        : 0;
    const patchHasTextForMerge = typeof patchSettingsForMerge[textKeyForMerge] === "string";
    const nextTextForMerge = patchHasTextForMerge
      ? clampProfileTextForStorage(patchSettingsForMerge[textKeyForMerge])
      : baseTextForMerge;

    let nextTimestampForMerge;
    if (typeof patchSettingsForMerge[timestampKeyForMerge] === "number") {
      nextTimestampForMerge = patchSettingsForMerge[timestampKeyForMerge];
    } else if (patchHasTextForMerge && nextTextForMerge !== baseTextForMerge) {
      nextTimestampForMerge = Date.now();
    } else {
      nextTimestampForMerge = baseTimestampForMerge;
    }

    return { text: nextTextForMerge, updatedAt: nextTimestampForMerge };
  }

  function mergeBooleanForStorage(baseValueForMerge, patchValueForMerge, fallbackValueForMerge) {
    if (typeof patchValueForMerge === "boolean") {
      return patchValueForMerge;
    }
    if (typeof baseValueForMerge === "boolean") {
      return baseValueForMerge;
    }
    return fallbackValueForMerge;
  }

  function mergeSettingsForStorage(baseSettingsForStorage, patchSettingsForStorage) {
    const safeBaseSettingsForStorage = baseSettingsForStorage || getDefaultSettingsForStorage();
    const safePatchSettingsForStorage = patchSettingsForStorage || {};

    const mergedAboutUserForStorage = mergeProfileTextForStorage(
      safeBaseSettingsForStorage,
      safePatchSettingsForStorage,
      "aboutUser",
      "aboutUserUpdatedAt"
    );
    const mergedAgentRulesForStorage = mergeProfileTextForStorage(
      safeBaseSettingsForStorage,
      safePatchSettingsForStorage,
      "agentRules",
      "agentRulesUpdatedAt"
    );

    return {
      enabledTools: {
        ...(safeBaseSettingsForStorage.enabledTools || {}),
        ...(safePatchSettingsForStorage.enabledTools || {})
      },
      aboutUser: mergedAboutUserForStorage.text,
      aboutUserUpdatedAt: mergedAboutUserForStorage.updatedAt,
      aboutUserEnabled: mergeBooleanForStorage(
        safeBaseSettingsForStorage.aboutUserEnabled,
        safePatchSettingsForStorage.aboutUserEnabled,
        true
      ),
      agentRules: mergedAgentRulesForStorage.text,
      agentRulesUpdatedAt: mergedAgentRulesForStorage.updatedAt,
      agentRulesEnabled: mergeBooleanForStorage(
        safeBaseSettingsForStorage.agentRulesEnabled,
        safePatchSettingsForStorage.agentRulesEnabled,
        true
      ),
      toastDurationMs:
        typeof safePatchSettingsForStorage.toastDurationMs === "number"
          ? safePatchSettingsForStorage.toastDurationMs
          : safeBaseSettingsForStorage.toastDurationMs,
      deleteChatsOlderThanDays:
        typeof safePatchSettingsForStorage.deleteChatsOlderThanDays === "number" ||
        safePatchSettingsForStorage.deleteChatsOlderThanDays === null
          ? safePatchSettingsForStorage.deleteChatsOlderThanDays
          : safeBaseSettingsForStorage.deleteChatsOlderThanDays,
      deleteClipsOlderThanDays:
        typeof safePatchSettingsForStorage.deleteClipsOlderThanDays === "number"
          ? safePatchSettingsForStorage.deleteClipsOlderThanDays
          : safeBaseSettingsForStorage.deleteClipsOlderThanDays,
      alertSound:
        typeof safePatchSettingsForStorage.alertSound === "boolean"
          ? safePatchSettingsForStorage.alertSound
          : safeBaseSettingsForStorage.alertSound,
      notifyRunFinished: mergeBooleanForStorage(
        safeBaseSettingsForStorage.notifyRunFinished,
        safePatchSettingsForStorage.notifyRunFinished,
        true
      ),
      reminderLeadTime:
        typeof safePatchSettingsForStorage.reminderLeadTime === "number"
          ? safePatchSettingsForStorage.reminderLeadTime
          : safeBaseSettingsForStorage.reminderLeadTime,
      sendPageContext:
        typeof safePatchSettingsForStorage.sendPageContext === "boolean"
          ? safePatchSettingsForStorage.sendPageContext
          : safeBaseSettingsForStorage.sendPageContext,
      longPromptCache: mergeBooleanForStorage(
        safeBaseSettingsForStorage.longPromptCache,
        safePatchSettingsForStorage.longPromptCache,
        true
      ),
      learnSiteNotes: mergeBooleanForStorage(
        safeBaseSettingsForStorage.learnSiteNotes,
        safePatchSettingsForStorage.learnSiteNotes,
        true
      ),
      keepDebugScreenshots: mergeBooleanForStorage(
        safeBaseSettingsForStorage.keepDebugScreenshots,
        safePatchSettingsForStorage.keepDebugScreenshots,
        false
      ),
      ttsEngine:
        safePatchSettingsForStorage.ttsEngine === "browser" ||
        safePatchSettingsForStorage.ttsEngine === "openrouter"
          ? safePatchSettingsForStorage.ttsEngine
          : safeBaseSettingsForStorage.ttsEngine,
      showTips: mergeBooleanForStorage(
        safeBaseSettingsForStorage.showTips,
        safePatchSettingsForStorage.showTips,
        true
      ),
      panelShortcut: mergePanelShortcutForStorage(
        safeBaseSettingsForStorage.panelShortcut,
        safePatchSettingsForStorage.panelShortcut
      )
    };
  }

  function normalizeHostnameForStorage(hostnameForStorage) {
    if (!hostnameForStorage || typeof hostnameForStorage !== "string") {
      return "";
    }
    return hostnameForStorage.trim().toLowerCase();
  }

  async function getSettingsForStorage() {
    const storedSettingsForStorage = await getFromStoreForStorage(
      getSyncStoreForStorage(),
      storageKeysForStorage.settings
    );
    return mergeSettingsForStorage(getDefaultSettingsForStorage(), storedSettingsForStorage || {});
  }

  // Reports whether the write actually landed. sync has a hard 8,192-byte-per-item cap, so a write
  // can fail (quota, storage unavailable) with nothing thrown; callers that show the user a result
  // must use this rather than assume success.
  async function saveSettingsWithStatusForStorage(nextSettingsForStorage) {
    const existingSettingsForStorage = await getSettingsForStorage();
    const mergedSettingsForStorage = mergeSettingsForStorage(existingSettingsForStorage, nextSettingsForStorage || {});
    const writeResultForStorage = await setToStoreForStorage(
      getSyncStoreForStorage(),
      storageKeysForStorage.settings,
      mergedSettingsForStorage
    );

    return {
      ok: writeResultForStorage.ok,
      error: writeResultForStorage.error,
      settings: writeResultForStorage.ok ? mergedSettingsForStorage : existingSettingsForStorage
    };
  }

  async function saveSettingsForStorage(nextSettingsForStorage) {
    const saveResultForStorage = await saveSettingsWithStatusForStorage(nextSettingsForStorage);
    return saveResultForStorage.settings;
  }

  async function saveLastCopyMetaForStorage(lastCopyMetaForStorage) {
    if (!lastCopyMetaForStorage || typeof lastCopyMetaForStorage !== "object") {
      return false;
    }

    const writeResultForLastCopy = await setToStoreForStorage(
      getLocalStoreForStorage(),
      storageKeysForStorage.lastCopyMeta,
      lastCopyMetaForStorage
    );
    return writeResultForLastCopy.ok;
  }

  async function getLastCopyMetaForStorage() {
    const storedLastCopyMetaForStorage = await getFromStoreForStorage(
      getLocalStoreForStorage(),
      storageKeysForStorage.lastCopyMeta
    );
    return storedLastCopyMetaForStorage || null;
  }

  async function exportAllForStorage() {
    const exportedSettingsForStorage = await getSettingsForStorage();

    return {
      version: 1,
      settings: exportedSettingsForStorage
    };
  }

  function sanitizeImportPayloadForStorage(payloadForStorage) {
    if (!payloadForStorage || typeof payloadForStorage !== "object") {
      return null;
    }

    const incomingSettingsForStorage = payloadForStorage.settings || {};
    const cleanedSettingsForStorage = mergeSettingsForStorage(getDefaultSettingsForStorage(), incomingSettingsForStorage);

    return {
      settings: cleanedSettingsForStorage
    };
  }

  async function importAllForStorage(payloadForStorage) {
    const sanitizedPayloadForStorage = sanitizeImportPayloadForStorage(payloadForStorage);
    if (!sanitizedPayloadForStorage) {
      return { ok: false, error: "Invalid import payload." };
    }

    const writeResultForImport = await setToStoreForStorage(
      getSyncStoreForStorage(),
      storageKeysForStorage.settings,
      sanitizedPayloadForStorage.settings
    );
    if (!writeResultForImport.ok) {
      return { ok: false, error: writeResultForImport.error || "Could not save the imported settings." };
    }
    return { ok: true };
  }

  async function resetAllForStorage() {
    await removeFromStoreForStorage(getSyncStoreForStorage(), storageKeysForStorage.settings);
    return { ok: true };
  }

  globalScopeForStorage.ABChatShared = {
    ...existingNamespaceForStorage,
    storageKeys: storageKeysForStorage,
    storageManager: {
      maxProfileTextChars: MAX_PROFILE_TEXT_CHARS_FOR_STORAGE,
      getDefaultSettings: getDefaultSettingsForStorage,
      getSettings: getSettingsForStorage,
      saveSettings: saveSettingsForStorage,
      saveSettingsWithStatus: saveSettingsWithStatusForStorage,
      saveLastCopyMeta: saveLastCopyMetaForStorage,
      getLastCopyMeta: getLastCopyMetaForStorage,
      exportAll: exportAllForStorage,
      importAll: importAllForStorage,
      resetAll: resetAllForStorage,
      normalizeHostname: normalizeHostnameForStorage
    }
  };
})();
