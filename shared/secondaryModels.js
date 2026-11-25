// The two models that do the extension's side jobs. The chat model is picked per chat; these are
// picked once, in Settings under Models.
//
// The helper model writes chat and note titles, summarizes fetched pages (web_fetch) and long chats
// (compaction), runs Deep research searches, and is the model the OCR plugin runs under for a PDF
// scanned end to end. The helper vision model describes images for a chat model that cannot see
// them and transcribes scanned PDF pages one at a time.
//
// The stored value is '' until the user picks a model, and '' means the default below. Nothing
// writes a default into storage, so a release that changes a default moves every user who never
// picked one, and a user who did pick keeps their choice.
//
// Read in all three contexts: the content script (the settings view, title generation, and the
// values handed to the agent loop), the offscreen document (the loop, its tools, and the PDF OCR
// job), and the service worker (which puts the stored values on each PDF OCR job). Nothing here
// touches the DOM or chrome.*, so it carries the CommonJS tail for tests/secondaryModels.test.js.

(function () {
  const globalScopeForSecondaryModels = globalThis;
  const nsForSecondaryModels = globalScopeForSecondaryModels.ABChatShared || {};

  const DEFAULT_CHEAP_MODEL_FOR_SECONDARY_MODELS = 'openai/gpt-4.1-nano';
  const DEFAULT_VISION_MODEL_FOR_SECONDARY_MODELS = 'openai/gpt-4.1-mini';

  // chrome.storage.local, beside abchat_selected_model and abchat_selected_image_model.
  const STORAGE_KEYS_FOR_SECONDARY_MODELS = Object.freeze({
    cheap: 'abchat_selected_cheap_model',
    vision: 'abchat_selected_vision_model'
  });

  function storedOrDefaultForSecondaryModels(storedForPick, defaultForPick) {
    return (typeof storedForPick === 'string' && storedForPick.trim()) ? storedForPick.trim() : defaultForPick;
  }

  function cheapModelForSecondaryModels(storedForCheap) {
    return storedOrDefaultForSecondaryModels(storedForCheap, DEFAULT_CHEAP_MODEL_FOR_SECONDARY_MODELS);
  }

  function visionModelForSecondaryModels(storedForVision) {
    return storedOrDefaultForSecondaryModels(storedForVision, DEFAULT_VISION_MODEL_FOR_SECONDARY_MODELS);
  }

  // The smallest context window, in tokens, a picker lists. Compaction sends the helper model up to
  // about 40% of the chat model's window, and a scanned PDF's OCR text is billed as its input, so a
  // small window fails on long chats. The vision model only ever gets a few images and a question,
  // so its floor guards nothing yet; it is kept separate so it can be lowered on its own.
  const MIN_CONTEXT_TOKENS_FOR_SECONDARY_MODELS = Object.freeze({
    cheap: 1000000,
    vision: 1000000
  });

  // A priced model has a known input and output price, neither below zero and at least one above
  // it. That leaves out free models (a ':free' variant, or one priced at zero), whose rate limits
  // would fail jobs that run on most turns, and router aliases such as openrouter/auto, which
  // OpenRouter lists at -1 because they have no fixed price and can route to an expensive model.
  function isPricedForSecondaryModels(modelForPrice) {
    if (!modelForPrice || typeof modelForPrice.id !== 'string' || /:free$/.test(modelForPrice.id)) return false;
    const promptForPrice = modelForPrice.promptCostPerMillion;
    const completionForPrice = modelForPrice.completionCostPerMillion;
    if (typeof promptForPrice !== 'number' || !Number.isFinite(promptForPrice) || promptForPrice < 0) return false;
    if (typeof completionForPrice !== 'number' || !Number.isFinite(completionForPrice) || completionForPrice < 0) return false;
    return promptForPrice > 0 || completionForPrice > 0;
  }

  // An unknown context length counts as too small.
  function hasContextForSecondaryModels(modelForContext, minTokensForContext) {
    const tokensForContext = Number(modelForContext && modelForContext.contextLength);
    return Number.isFinite(tokensForContext) && tokensForContext >= minTokensForContext;
  }

  // The helper model's picker: priced models with at least the cheap floor's context window.
  function cheapCandidatesForSecondaryModels(modelsForCheap) {
    return (Array.isArray(modelsForCheap) ? modelsForCheap : []).filter(function (modelForCheap) {
      return isPricedForSecondaryModels(modelForCheap)
        && hasContextForSecondaryModels(modelForCheap, MIN_CONTEXT_TOKENS_FOR_SECONDARY_MODELS.cheap);
    });
  }

  // The helper vision model's picker: the same, with the vision floor, for models that take images.
  // supportsVision comes from the panel's mapped model list.
  function visionCandidatesForSecondaryModels(modelsForVision) {
    return (Array.isArray(modelsForVision) ? modelsForVision : []).filter(function (modelForVision) {
      return isPricedForSecondaryModels(modelForVision)
        && hasContextForSecondaryModels(modelForVision, MIN_CONTEXT_TOKENS_FOR_SECONDARY_MODELS.vision)
        && modelForVision.supportsVision === true;
    });
  }

  nsForSecondaryModels.secondaryModels = {
    DEFAULT_CHEAP_MODEL: DEFAULT_CHEAP_MODEL_FOR_SECONDARY_MODELS,
    DEFAULT_VISION_MODEL: DEFAULT_VISION_MODEL_FOR_SECONDARY_MODELS,
    STORAGE_KEYS: STORAGE_KEYS_FOR_SECONDARY_MODELS,
    MIN_CONTEXT_TOKENS: MIN_CONTEXT_TOKENS_FOR_SECONDARY_MODELS,
    cheapModel: cheapModelForSecondaryModels,
    visionModel: visionModelForSecondaryModels,
    cheapCandidates: cheapCandidatesForSecondaryModels,
    visionCandidates: visionCandidatesForSecondaryModels
  };
  globalScopeForSecondaryModels.ABChatShared = nsForSecondaryModels;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForSecondaryModels.secondaryModels;
  }
})();
