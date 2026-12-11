// Caps the video tool's billed operations for each message the user sends: generated clips,
// music and voiceovers, each with its own limit from agent/videoRules.js. A clip can cost a dollar
// or more, so a model retrying a clip it does not like cannot run up a large bill on one message.
// It loads only in the offscreen document, where the agent loop runs.
(function () {
  const globalScopeForVideoGenerationCap = globalThis;
  const nsForVideoGenerationCap = globalScopeForVideoGenerationCap.ABChatAgent || {};
  if (!nsForVideoGenerationCap.hooks || typeof nsForVideoGenerationCap.hooks.register !== 'function') {
    globalScopeForVideoGenerationCap.ABChatAgent = nsForVideoGenerationCap;
    return;
  }

  const LIMIT_KEYS_FOR_VIDEO_GENERATION_CAP = {
    generate_clip: { limit: 'clipsPerMessage', counter: 'videoClipSlotsUsed', noun: 'video clips' },
    generate_music: { limit: 'musicPerMessage', counter: 'musicSlotsUsed', noun: 'music tracks' },
    voiceover: { limit: 'voiceoversPerMessage', counter: 'voiceoverSlotsUsed', noun: 'voiceovers' }
  };

  nsForVideoGenerationCap.hooks.register('PreToolUse', {
    name: 'video-generation-cap',
    priority: 0,
    handler: async function (payloadForCap, turnContextForCap) {
      if (!payloadForCap || payloadForCap.toolName !== 'video') return;
      const operationForCap = String((payloadForCap.args && payloadForCap.args.operation) || '');
      const keysForCap = LIMIT_KEYS_FOR_VIDEO_GENERATION_CAP[operationForCap];
      if (!keysForCap || !turnContextForCap || !turnContextForCap.annotations) return;
      const rulesForCap = (globalScopeForVideoGenerationCap.ABChatAgent || {}).videoRules;
      const limitForCap = rulesForCap && rulesForCap.LIMITS ? Number(rulesForCap.LIMITS[keysForCap.limit]) : 4;
      const annotationsForCap = turnContextForCap.annotations;
      const usedForCap = Number(annotationsForCap[keysForCap.counter]) || 0;
      if (usedForCap >= limitForCap) {
        return {
          block: {
            reason: 'At most ' + limitForCap + ' ' + keysForCap.noun + ' can be made for one message, and that many were made. '
              + 'Do not call video with operation "' + operationForCap + '" again; tell the user, who can ask for more in a new message.'
          }
        };
      }
      annotationsForCap[keysForCap.counter] = usedForCap + 1;
    }
  });

  globalScopeForVideoGenerationCap.ABChatAgent = nsForVideoGenerationCap;
})();
