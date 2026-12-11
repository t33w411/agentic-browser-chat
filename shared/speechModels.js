// The OpenRouter text-to-speech models that Settings offers for Read aloud and for the video tool's
// voiceover, and how each one is billed.
//
// OpenRouter gives a speech model's price as pricing.prompt and pricing.completion, with no unit.
// A model with an input price only is billed by the character of text. Gemini's and Qwen's also
// have an output price, and their numbers match their makers' prices per million tokens in and
// out. ByteDance's Seed Audio has an output price only, and no unit is given for it. So an input
// price of zero means free only when there is no output price: Read aloud once listed Seed Audio
// as free because it checked the input price alone, and sorted it first as the cheapest.
//
// Read in the content script only: the settings view, and the voiceover price the panel hands the
// agent loop. Nothing here touches the DOM or chrome.*, so it carries the CommonJS tail for
// tests/speechModels.test.js.

(function () {
  const globalScopeForSpeechModels = globalThis;
  const nsForSpeechModels = globalScopeForSpeechModels.ABChatShared || {};

  // 'free', 'character' (billed per character of text), 'token' (billed per token in and out),
  // 'unlisted' (an output price with no stated unit), or '' when the list gives no price.
  function billingForSpeechModels(recordForBilling) {
    const record = recordForBilling || {};
    const input = Number(record.promptCostPerMillion);
    const output = Number(record.completionCostPerMillion);
    if (output > 0) return input > 0 ? 'token' : 'unlisted';
    if (/:free$/.test(String(record.id || '')) || input === 0) return 'free';
    if (Number.isFinite(input) && input > 0) return 'character';
    return '';
  }

  // $0.99, $15.00, $0.023: two decimals from a dollar up, three below with a trailing zero dropped.
  function priceTextForSpeechModels(dollarsForText) {
    if (!Number.isFinite(dollarsForText) || dollarsForText < 0) return '';
    if (dollarsForText >= 1) return '$' + dollarsForText.toFixed(2);
    return '$' + dollarsForText.toFixed(3).replace(/0$/, '');
  }

  // What a model costs, for its label in a picker, or ''. A free model whose name already ends in
  // "(free)", as OpenRouter names its :free variants, gets no note, so no label says free twice.
  function priceNoteForSpeechModels(recordForNote) {
    const billing = billingForSpeechModels(recordForNote);
    if (billing === 'free') return /\(free\)\s*$/i.test(String((recordForNote && recordForNote.name) || '')) ? '' : 'free';
    if (billing === 'character') return priceTextForSpeechModels(Number(recordForNote.promptCostPerMillion)) + ' per million characters';
    if (billing === 'token') {
      return priceTextForSpeechModels(Number(recordForNote.promptCostPerMillion)) + ' in, '
        + priceTextForSpeechModels(Number(recordForNote.completionCostPerMillion)) + ' out per million tokens';
    }
    if (billing === 'unlisted') return 'priced by the sound made; unit not listed';
    return '';
  }

  // Dollars per million characters, for estimating a voiceover's cost from its text, which
  // OpenRouter does not report: 0 for a free model, the input price for one billed by the
  // character, and null for any other, whose cost the text's length does not give.
  function characterPricePerMillionForSpeechModels(recordForPrice) {
    const billing = billingForSpeechModels(recordForPrice);
    if (billing === 'free') return 0;
    if (billing === 'character') return Number(recordForPrice.promptCostPerMillion);
    return null;
  }

  // Free and per-character models first, cheapest first, then the ones billed by the token, then
  // the ones whose price says nothing comparable. A price per token and one per character cannot be
  // put in one order.
  const BILLING_ORDER_FOR_SPEECH_MODELS = { free: 0, character: 0, token: 1, unlisted: 2, '': 2 };
  function compareForSpeechModels(a, b) {
    const groupA = BILLING_ORDER_FOR_SPEECH_MODELS[billingForSpeechModels(a)];
    const groupB = BILLING_ORDER_FOR_SPEECH_MODELS[billingForSpeechModels(b)];
    if (groupA !== groupB) return groupA - groupB;
    const priceA = Number.isFinite(Number(a && a.promptCostPerMillion)) && a.promptCostPerMillion !== null ? Number(a.promptCostPerMillion) : Infinity;
    const priceB = Number.isFinite(Number(b && b.promptCostPerMillion)) && b.promptCostPerMillion !== null ? Number(b.promptCostPerMillion) : Infinity;
    if (priceA !== priceB) return priceA - priceB;
    return String((a && a.name) || '').localeCompare(String((b && b.name) || ''));
  }

  // Dollars per unit to dollars per million, to six decimals: 0.00000099 times a million is
  // 0.9900000000000001 in floating point.
  function perMillionForSpeechModels(dollarsPerUnit) {
    return Math.round(dollarsPerUnit * 1e12) / 1e6;
  }

  // OpenRouter's speech models (/models?output_modalities=speech) as the pickers' records, in the
  // pickers' order: { id, name, voices, promptCostPerMillion, completionCostPerMillion, isFree }.
  // A model with no voices is left out, since both pickers need one to send.
  function fromCatalogForSpeechModels(rawModels) {
    return (Array.isArray(rawModels) ? rawModels : []).map(function (model) {
      if (!model || !model.id) return null;
      const outputs = model.architecture && Array.isArray(model.architecture.output_modalities) ? model.architecture.output_modalities : [];
      if (outputs.indexOf('speech') === -1) return null;
      const voices = Array.isArray(model.supported_voices)
        ? model.supported_voices.filter(function (voice) { return typeof voice === 'string' && voice; })
        : [];
      if (!voices.length) return null;
      const pricing = model.pricing || {};
      const inputRaw = Number(pricing.prompt);
      const outputRaw = Number(pricing.completion);
      const record = {
        id: model.id,
        name: model.name || model.id,
        voices: voices,
        promptCostPerMillion: pricing.prompt !== undefined && Number.isFinite(inputRaw) ? perMillionForSpeechModels(inputRaw) : null,
        completionCostPerMillion: pricing.completion !== undefined && Number.isFinite(outputRaw) ? perMillionForSpeechModels(outputRaw) : null
      };
      record.isFree = billingForSpeechModels(record) === 'free';
      return record;
    }).filter(Boolean).sort(compareForSpeechModels);
  }

  nsForSpeechModels.speechModels = {
    billing: billingForSpeechModels,
    priceNote: priceNoteForSpeechModels,
    characterPricePerMillion: characterPricePerMillionForSpeechModels,
    compare: compareForSpeechModels,
    fromCatalog: fromCatalogForSpeechModels
  };
  globalScopeForSpeechModels.ABChatShared = nsForSpeechModels;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForSpeechModels.speechModels;
  }
})();
