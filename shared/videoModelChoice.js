// Which video clip models suit what the user wants to do, for the chooser in Settings and the
// switch under a reply whose clip needed something the chosen model can't do.
//
// What a model can do comes from OpenRouter's catalog, read into each option by videoModelOptions
// in agent/videoRules.js (startFrame, endFrame, takesImages, sound). Whether a model takes pictures
// of people is not in the catalog, so the video tool notes each model's answer when it sends some:
// 'accepted' when the job went through, 'refused' when the provider turned it down at submit,
// before billing. The worker keeps the notes in chrome.storage.local, and this file reads and
// merges them.
//
// Read in the content script (the settings view and the chat) and in the worker (the notes).
// Nothing here touches the DOM or chrome.*, so it carries the CommonJS tail for
// tests/videoModelChoice.test.js.

(function () {
  const globalScopeForVideoModelChoice = globalThis;
  const nsForVideoModelChoice = globalScopeForVideoModelChoice.ABChatShared || {};

  // The goals the chooser can filter by: carry on from a clip or change its middle (both frames),
  // keep a person the same (pictures of people), and clips with sound.
  const GOALS_FOR_VIDEO_MODEL_CHOICE = Object.freeze(['continue', 'person', 'sound']);

  // 'accepted' or 'refused' when a model has been sent pictures of people, '' when it has not.
  function pictureNoteForVideoModelChoice(notesForNote, modelIdForNote) {
    const notes = notesForNote && typeof notesForNote === 'object' ? notesForNote : {};
    const note = Object.prototype.hasOwnProperty.call(notes, modelIdForNote) ? notes[modelIdForNote] : null;
    const pictures = note && typeof note === 'object' ? note.pictures : '';
    return pictures === 'accepted' || pictures === 'refused' ? pictures : '';
  }

  // Whether an option fits a goal. A model that refused pictures of people is left out of "keep a
  // person the same"; one never tried stays in, since the catalog can't say.
  function fitsGoalForVideoModelChoice(optionForGoal, goalForFit, pictureNoteForFit) {
    const option = optionForGoal || {};
    if (goalForFit === 'continue') return !!(option.startFrame && option.endFrame);
    if (goalForFit === 'person') return !!option.takesImages && pictureNoteForFit !== 'refused';
    if (goalForFit === 'sound') return option.sound === 'yes';
    return true;
  }

  // Whether a model can do what a clip needed: 'end_frame' (end on a frame) or 'pictures' (take
  // pictures of people). For pictures, only a note that it accepted them counts.
  function meetsNeedForVideoModelChoice(optionForNeed, notesForNeed, needForNeed) {
    if (!optionForNeed) return false;
    if (needForNeed === 'end_frame') return !!optionForNeed.endFrame;
    if (needForNeed === 'pictures') return pictureNoteForVideoModelChoice(notesForNeed, optionForNeed.id) === 'accepted';
    return false;
  }

  // The models to offer when a clip needed something: only those known to do it, never the
  // current one, in the list's order (cheapest first), at most max. Each offer is one click that
  // shows its price, so a model whose price a second is not known (one priced by video tokens) is
  // left to the chooser, where it says how it is priced.
  function choicesForVideoModelChoice(optionsForChoices, notesForChoices, needForChoices, currentIdForChoices, maxForChoices) {
    const max = Number(maxForChoices) > 0 ? Number(maxForChoices) : 3;
    return (Array.isArray(optionsForChoices) ? optionsForChoices : []).filter(function (option) {
      return !!(option && option.id && option.id !== currentIdForChoices && Number(option.perSecond) > 0
        && meetsNeedForVideoModelChoice(option, notesForChoices, needForChoices));
    }).slice(0, max);
  }

  // The notes with one model's latest answer, keeping the newest max so they never grow without
  // end. Anything that is not a note is dropped.
  function mergeNoteForVideoModelChoice(notesForMerge, modelIdForMerge, picturesForMerge, nowForMerge, maxForMerge) {
    const notes = notesForMerge && typeof notesForMerge === 'object' ? notesForMerge : {};
    const id = String(modelIdForMerge || '');
    const merged = {};
    Object.keys(notes).forEach(function (key) {
      const pictures = pictureNoteForVideoModelChoice(notes, key);
      if (key !== id && pictures) merged[key] = { pictures: pictures, at: String(notes[key].at || '') };
    });
    if (id && (picturesForMerge === 'accepted' || picturesForMerge === 'refused')) {
      merged[id] = { pictures: picturesForMerge, at: String(nowForMerge || '') };
    }
    const max = Number(maxForMerge) > 0 ? Number(maxForMerge) : 200;
    const keys = Object.keys(merged);
    if (keys.length <= max) return merged;
    keys.sort(function (a, b) { return merged[b].at.localeCompare(merged[a].at); });
    const kept = {};
    keys.slice(0, max).forEach(function (key) { kept[key] = merged[key]; });
    return kept;
  }

  nsForVideoModelChoice.videoModelChoice = {
    GOALS: GOALS_FOR_VIDEO_MODEL_CHOICE,
    pictureNote: pictureNoteForVideoModelChoice,
    fitsGoal: fitsGoalForVideoModelChoice,
    meetsNeed: meetsNeedForVideoModelChoice,
    choices: choicesForVideoModelChoice,
    mergeNote: mergeNoteForVideoModelChoice
  };
  globalScopeForVideoModelChoice.ABChatShared = nsForVideoModelChoice;

  if (typeof module === 'object' && module && module.exports) {
    module.exports = nsForVideoModelChoice.videoModelChoice;
  }
})();
