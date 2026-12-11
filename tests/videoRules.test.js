// The pure rules of the video tool (agent/videoRules.js): times, which frames a look shows, the
// make plan, captions, transcripts, the model lists in Settings, and the clip request. The browser
// suite tests/browser/extension/video.mjs covers decoding, rendering and the page's player.
//
// Checked against copies of the rules with one thing changed each: with music left at full volume
// under speech, the plan test fails; with a caption word kept by its start rather than its middle,
// the trimmed-clip caption test fails, since "two" starts before the cut and is mostly after it;
// with groups ended at their last word and no hold, the hold test fails; with chunk cuts taken at
// the nominal time, the quiet-cut test fails; with video models that need an image offered, the
// options test fails; with the attachment description including the transcript state, the stable
// description test fails. With groups that ignore where a caption line or a scene ends, the two
// tests about lines and scenes fail, as the reel "Hello world Hi, I'm" showed; with a dissolve
// that starts its scene where the last one ends, the dissolve test fails; with text captions let
// through over speech, the refusal test fails, and so does the reworded test, which has no switch.
// Against the rules before motion graphics, the colour card, transition, text style and recipe
// tests fail (no colour scenes, slide and wipe read as a cut, no styles, no recipe functions); with
// "fade" given the new entrance time, the test that fade is unchanged fails. The last frame and
// references test fails against a request builder that ignores both, one that sends references
// with a frame, and one that trusts a model naming no roles to end a clip; the end frame test
// fails with the end defaulting to a video's last frame.

const test = require('node:test');
const assert = require('node:assert');

const rules = require('../agent/videoRules.js');

// What make's lookup returns for the files of a made-up chat.
const FILES_FOR_TEST = {
  1: { kind: 'video', name: 'talk.mp4', duration: 60, hasVideo: true, hasAudio: true, width: 1920, height: 1080, hasTranscript: true, speaks: true, spokenText: 'hi im an ai influencer welcome to my channel' },
  2: { kind: 'video', name: 'broll.mp4', duration: 20, hasVideo: true, hasAudio: true, width: 1920, height: 1080, hasTranscript: false },
  3: { kind: 'generated_image', name: 'cover.png', hasVideo: false, hasAudio: false },
  4: { kind: 'generated_audio', name: 'song.mp3', duration: 30, hasVideo: false, hasAudio: true },
  5: { kind: 'generated_audio', name: 'voice.mp3', duration: 8, hasVideo: false, hasAudio: true, hasTranscript: true, speaks: true, spokenText: 'hello there friend', transcriptSource: 'tts' },
  6: { kind: 'audio', name: 'interview.m4a', duration: 40, hasVideo: false, hasAudio: true, hasTranscript: false },
  // A generated clip with sound that was transcribed and says nothing (waves, wind, music).
  7: { kind: 'generated_video', name: 'sea.mp4', duration: 6, hasVideo: true, hasAudio: true, width: 720, height: 1280, hasTranscript: true, speaks: false }
};
const lookupForTest = (id) => FILES_FOR_TEST[id] || null;

test('times read as seconds, minutes and seconds, or hours, and print back', function () {
  assert.strictEqual(rules.parseTime(75), 75);
  assert.strictEqual(rules.parseTime('75.5'), 75.5);
  assert.strictEqual(rules.parseTime('1:15'), 75);
  assert.strictEqual(rules.parseTime('1:15.5'), 75.5);
  assert.strictEqual(rules.parseTime('01:02:03'), 3723);
  assert.ok(Number.isNaN(rules.parseTime('1:75')));
  assert.ok(Number.isNaN(rules.parseTime('')));
  assert.ok(Number.isNaN(rules.parseTime(-3)));
  assert.strictEqual(rules.formatTime(7), '0:07');
  assert.strictEqual(rules.formatTime(65.5), '1:05.5');
  assert.strictEqual(rules.formatTime(3723), '1:02:03');
});

test('a size reads as the chat\'s media card writes it', function () {
  assert.strictEqual(rules.sizeText(512), '512 B');
  assert.strictEqual(rules.sizeText(140533), '137.2 KB');
  assert.strictEqual(rules.sizeText(876150), '855.6 KB');
  assert.strictEqual(rules.sizeText(13 * 1024 * 1024), '13.0 MB');
  assert.strictEqual(rules.sizeText(4 * 1024 * 1024 * 1024), '4.00 GB');
});

test('a look at named moments sorts them, drops repeats and shows four or fewer full size', function () {
  const four = rules.lookTimes({ at: ['0:30', 5, '5', 12] }, 60);
  assert.deepStrictEqual(four, { times: [5, 12, 30], full: true });
  const five = rules.lookTimes({ at: [1, 2, 3, 4, 5] }, 60);
  assert.strictEqual(five.full, false);
  assert.match(rules.lookTimes({ at: ['1:30'] }, 60).error, /past the end \(1:00\)/);
  assert.match(rules.lookTimes({ at: ['soon'] }, 60).error, /at\[0\] is not a time/);
  // A tab's player seeks for each frame, so it takes fewer.
  assert.match(rules.lookTimes({ at: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] }, 60, 12).error, /At most 12 moments/);
});

test('a look over a range spreads its frames evenly, never closer than a tenth of a second', function () {
  const spread = rules.lookTimes({ from: 10, to: 20, count: 5 }, 60);
  assert.deepStrictEqual(spread, { times: [11, 13, 15, 17, 19], full: false });
  assert.strictEqual(rules.lookTimes({}, 60).times.length, 36);
  assert.strictEqual(rules.lookTimes({}, 60, 12).times.length, 12);
  assert.strictEqual(rules.lookTimes({ from: 10, to: 10.3, count: 9 }, 60).times.length, 3);
  assert.match(rules.lookTimes({ from: 70 }, 60).error, /past the end/);
  assert.match(rules.lookTimes({ from: 20, to: 10 }, 60).error, /to must be after from/);
  assert.strictEqual(rules.lookPictureCount(rules.lookTimes({ count: 12 }, 60)), 2);
});

test('a contact sheet stays within its edge and puts nine frames three across', function () {
  const nine = rules.sheetLayout(16 / 9, 9, 1500);
  assert.ok(nine.width <= 1500 && nine.height <= 1500, JSON.stringify([nine.width, nine.height]));
  assert.strictEqual(new Set(nine.cells.map((c) => c.x)).size, 3);
  const tall = rules.sheetLayout(9 / 16, 9, 1500);
  assert.ok(tall.width <= 1500 && tall.height <= 1500, JSON.stringify([tall.width, tall.height]));
  assert.ok(tall.cells.every((c) => c.y > c.labelY), 'each label sits above its frame');
  assert.strictEqual(rules.sheetLayout(16 / 9, 2, 1500).cells.length, 2);
});

test('a plan lays scenes end to end and puts music under speech', function () {
  const result = rules.normalizePlan({
    title: 'Highlights',
    scenes: [
      { blob_id: 1, from: '0:10', to: '0:18' },
      { blob_id: 3, duration: 2 },
      { blob_id: 2, from: 4, to: 6, volume: 0, transition: 'fade' }
    ],
    audio: [{ blob_id: 4, loop: true }]
  }, lookupForTest);
  assert.ok(result.plan, JSON.stringify(result.errors));
  const plan = result.plan;
  assert.deepStrictEqual([plan.width, plan.height, plan.fps, plan.duration], [1080, 1920, 30, 12]);
  assert.deepStrictEqual(plan.scenes.map((s) => [s.type, s.outStart, s.duration, s.fit]), [['clip', 0, 8, 'blur'], ['image', 8, 2, 'cover'], ['clip', 10, 2, 'blur']]);
  assert.strictEqual(plan.scenes[1].motion, 'zoom_in');
  assert.strictEqual(plan.scenes[2].transition, 'fade');
  // The first clip speaks, so the song is quiet under it, and captions come from speech.
  assert.deepStrictEqual([plan.audio[0].role, plan.audio[0].volume, plan.audio[0].loop], ['music', 0.2, true]);
  assert.strictEqual(plan.captions.source, 'speech');
});

test('music alone is louder, and a voiceover is a voice by its transcript\'s source', function () {
  const quiet = rules.normalizePlan({ scenes: [{ blob_id: 3 }], audio: [{ blob_id: 4 }] }, lookupForTest).plan;
  assert.strictEqual(quiet.audio[0].volume, 0.8);
  assert.strictEqual(quiet.captions.source, 'none');
  const voiced = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 8 }], audio: [{ blob_id: 5 }, { blob_id: 4 }] }, lookupForTest).plan;
  assert.deepStrictEqual(voiced.audio.map((a) => [a.role, a.volume]), [['voice', 1], ['music', 0.2]]);
  assert.strictEqual(voiced.captions.source, 'speech');
});

test('a plan with mistakes names each one, and asks for a transcript before speech captions', function () {
  const result = rules.normalizePlan({
    shape: '3:2',
    scenes: [{ blob_id: 2 }, { blob_id: 4 }, { blob_id: 99 }, { blob_id: 1, from: 61 }],
    audio: [{ blob_id: 3 }, { blob_id: 6, start: 500 }],
    texts: [{ text: '' }]
  }, lookupForTest);
  const errors = result.errors || [];
  const expected = [
    /^shape must be one of 9:16, 16:9, 1:1, 4:5\.$/,
    /^scenes\[1\]: blob 4 is sound only\. Put it in audio instead\.$/,
    /^scenes\[2\]: blob_id 99 is not a file in this chat\.$/,
    /^scenes\[3\]: from \(1:01\) is past the end of blob 1 \(1:00\)\.$/,
    /^audio\[0\]: blob 3 has no sound\.$/,
    /^audio\[1\]: start \(8:20\) is after the video ends \(0:20\)\.$/,
    /^scenes\[0\]: blob 2 has sound but no transcript yet, and captions follow what a clip says\./,
    /^texts\[0\]: text is empty\.$/
  ];
  expected.forEach((pattern) => assert.ok(errors.some((e) => pattern.test(e)), pattern + ' in ' + JSON.stringify(errors, null, 1)));
  assert.strictEqual(errors.length, expected.length, JSON.stringify(errors, null, 1));
  const tooLong = rules.normalizePlan({ scenes: [{ blob_id: 1 }, { blob_id: 1 }, { blob_id: 1 }, { blob_id: 1 }] }, lookupForTest);
  assert.ok(tooLong.errors.some((e) => /add up to 4:00\. A video can be at most 3:00\./.test(e)), JSON.stringify(tooLong.errors));
});

test('caption words move to the output\'s time, and a word belongs to the scene holding its middle', function () {
  const plan = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 2 }, { blob_id: 1, from: 10, to: 12 }] }, lookupForTest).plan;
  const transcript = { words: [['one', 9.0, 9.6], ['two', 9.8, 10.6], ['three', 10.7, 11.2], ['four', 11.7, 12.5], ['five', 12.6, 13]] };
  const words = rules.captionWords(plan, (id) => (id === 1 ? transcript : null));
  assert.deepStrictEqual(words.map((w) => [w.text, w.start, w.end]), [['two', 2, 2.6], ['three', 2.7, 3.2]]);
});

test('a voiceover\'s words are cut off where the video ends', function () {
  const plan = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 2 }], audio: [{ blob_id: 5, start: 1 }] }, lookupForTest).plan;
  const voice = { words: [['hello', 0.1, 0.5], ['there', 0.6, 0.9], ['friend', 1.2, 1.6]] };
  const words = rules.captionWords(plan, () => voice);
  assert.deepStrictEqual(words.map((w) => w.text), ['hello', 'there']);
  assert.strictEqual(words[0].start, 1.1);
});

test('captions from text lines share each line\'s time by word length', function () {
  const plan = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 4 }], captions: { source: 'text', lines: [{ text: 'big news today', start: 0, end: 3 }] } }, lookupForTest).plan;
  const words = rules.captionWords(plan, () => null);
  assert.deepStrictEqual(words.map((w) => w.text), ['big', 'news', 'today']);
  assert.strictEqual(words[0].start, 0);
  assert.ok(Math.abs(words[2].end - 3) < 0.01);
});

test('caption groups break at the word limit, a sentence end and a pause, and hold until the next', function () {
  const words = [
    { text: 'This', start: 0, end: 0.2 }, { text: 'is', start: 0.25, end: 0.4 }, { text: 'a', start: 0.45, end: 0.5 },
    { text: 'quick', start: 0.55, end: 0.8 }, { text: 'test.', start: 0.85, end: 1.1 },
    { text: 'Next', start: 1.2, end: 1.4 }, { text: 'line', start: 1.45, end: 1.7 },
    { text: 'later', start: 3, end: 3.3 }
  ];
  const groups = rules.groupCaptions(words, { maxWords: 4 });
  assert.deepStrictEqual(groups.map((g) => g.words.map((w) => w.text).join(' ')), ['This is a quick', 'test.', 'Next line', 'later']);
  assert.strictEqual(groups[0].end, 0.85, 'held until the next group starts');
  assert.strictEqual(groups[2].end, 2.2, 'held half a second after the last word when the next is far');
  const at = rules.captionAt(groups, 0.6);
  assert.strictEqual(at.group, groups[0]);
  assert.strictEqual(at.active, 3);
  assert.strictEqual(rules.captionAt(groups, 2.5), null);
});

// The reel that showed the bug: two caption lines, the first ending 0.4 s before the second and with
// no full stop, came out as "Hello world Hi, I'm", so the second line showed under the first clip.
test('a caption line never runs into the next one, however close they are', function () {
  const plan = rules.normalizePlan({
    scenes: [{ blob_id: 2, from: 0, to: 5, volume: 0 }, { blob_id: 2, from: 5, to: 11, volume: 0 }],
    captions: { source: 'text', lines: [{ text: 'Hello world', start: 0, end: 4.8 }, { text: "Hi, I'm an AI influencer", start: 5.2, end: 10.8 }], max_words: 4 }
  }, lookupForTest).plan;
  const groups = rules.groupCaptions(rules.captionWords(plan, () => null), { maxWords: plan.captions.style.maxWords });
  assert.deepStrictEqual(groups.map((g) => g.words.map((w) => w.text).join(' ')), ['Hello world', "Hi, I'm an AI", 'influencer']);
  assert.ok(groups[0].end <= 5.2, 'the first line is gone when the second starts');
});

test('speech from two scenes is never shown as one caption', function () {
  const plan = rules.normalizePlan({ scenes: [{ blob_id: 1, from: 0, to: 2 }, { blob_id: 1, from: 30, to: 32 }] }, lookupForTest).plan;
  const transcript = { words: [['so', 1.2, 1.5], ['then', 1.6, 1.9], ['we', 30.1, 30.3], ['went', 30.4, 30.7]] };
  const groups = rules.groupCaptions(rules.captionWords(plan, () => transcript), { maxWords: 4 });
  assert.deepStrictEqual(groups.map((g) => g.words.map((w) => w.text).join(' ')), ['so then', 'we went']);
});

test('a dissolve overlaps two scenes by half a second, or a third of the shorter, and shortens the video', function () {
  const plan = rules.normalizePlan({
    scenes: [
      { blob_id: 1, from: 0, to: 5, transition: 'dissolve' },
      { blob_id: 1, from: 10, to: 16, transition: 'dissolve' },
      { blob_id: 3, duration: 0.9, transition: 'dissolve' },
      { blob_id: 2, from: 0, to: 2, transition: 'fade' }
    ],
    captions: { source: 'none' }
  }, lookupForTest).plan;
  // The first scene has nothing to blend from, so it fades in from black.
  assert.deepStrictEqual(plan.scenes.map((s) => [s.transition, s.overlap, s.outStart]),
    [['fade', 0, 0], ['dissolve', 0.5, 4.5], ['dissolve', 0.3, 10.2], ['fade', 0, 11.1]]);
  assert.strictEqual(plan.duration, 13.1);
  const cut = rules.normalizePlan({ scenes: [{ blob_id: 1, from: 0, to: 5 }, { blob_id: 1, from: 10, to: 16 }] }, lookupForTest).plan;
  assert.deepStrictEqual(cut.scenes.map((s) => [s.transition, s.overlap, s.outStart]), [['cut', 0, 0], ['cut', 0, 5]]);
  assert.strictEqual(cut.duration, 11);
});

// Twice the agent captioned a clip that spoke with its own text lines, spread over the whole clip,
// so "Hi, I'm an AI influencer" showed four seconds before he said it. Captions in a video that
// speaks now always come from the speech.
test('text captions over a clip or voice that speaks are refused, and the default over speech is speech', function () {
  const lines = [{ text: 'Hello world', start: 0, end: 2 }];
  const overSpeech = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 2 }, { blob_id: 1, from: 0, to: 3 }], captions: { source: 'text', lines } }, lookupForTest);
  assert.deepStrictEqual(overSpeech.errors, ['captions.source "text" is only for a video nobody speaks in, and scenes[1] (blob 1) speaks. Captions in a video that speaks follow the speech: leave captions.source out or set it to "speech", with no lines. Put words nobody says in texts.']);
  const overVoice = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 3 }], audio: [{ blob_id: 5 }], captions: { source: 'text', lines } }, lookupForTest);
  assert.ok((overVoice.errors || []).some((e) => /and audio\[0\] \(blob 5\) speaks\./.test(e)), JSON.stringify(overVoice.errors));
  const unheard = rules.normalizePlan({ scenes: [{ blob_id: 2, from: 0, to: 3 }], captions: { source: 'text', lines } }, lookupForTest);
  assert.ok((unheard.errors || []).some((e) => /^scenes\[0\]: blob 2 has sound but no transcript yet/.test(e)), JSON.stringify(unheard.errors));
  assert.strictEqual(rules.normalizePlan({ scenes: [{ blob_id: 1, from: 0, to: 3 }] }, lookupForTest).plan.captions.source, 'speech');
});

test('text captions stay for a video nobody speaks in: images, music, a muted clip, a clip heard saying nothing', function () {
  const lines = [{ text: 'Calm seas', start: 0, end: 2 }];
  const cases = {
    images: { scenes: [{ blob_id: 3, duration: 3 }], audio: [{ blob_id: 4 }] },
    muted: { scenes: [{ blob_id: 1, from: 0, to: 3, volume: 0 }] },
    silent: { scenes: [{ blob_id: 7 }] }
  };
  Object.keys(cases).forEach((name) => {
    const result = rules.normalizePlan(Object.assign({ captions: { source: 'text', lines } }, cases[name]), lookupForTest);
    assert.ok(result.plan, name + ': ' + JSON.stringify(result.errors));
    assert.strictEqual(result.plan.captions.source, 'text');
  });
  // A clip heard saying nothing does not ask for a transcript again before speech captions.
  const spoken = rules.normalizePlan({ scenes: [{ blob_id: 7 }, { blob_id: 1, from: 0, to: 2 }] }, lookupForTest);
  assert.ok(spoken.plan, JSON.stringify(spoken.errors));
});

// The switch for captions in other words than those spoken, which the user asks for: a translation
// or a shorter version. Checked against the rules without it: the plan is refused as text over speech.
test('reworded captions go over speech, unlit, but never word for word what is said', function () {
  const spanish = [{ text: '¡Hola, soy un influencer de IA!', start: 0, end: 2 }, { text: 'Bienvenidos a mi canal', start: 2, end: 4 }];
  const result = rules.normalizePlan({ scenes: [{ blob_id: 1, from: 0, to: 4 }], captions: { source: 'text', reworded: true, lines: spanish } }, lookupForTest);
  assert.ok(result.plan, JSON.stringify(result.errors));
  assert.strictEqual(result.plan.captions.reworded, true);
  const groups = rules.groupCaptions(rules.captionWords(result.plan, () => null), { maxWords: 4 });
  assert.ok(groups.length >= 2 && groups.every((g) => g.plain === true));
  assert.deepStrictEqual(rules.captionAt(groups, 0.5), { group: groups[0], active: -1 }, 'no word is lit');
  // A line that is what is said, word for word, is refused, punctuation and case aside.
  const same = rules.normalizePlan({ scenes: [{ blob_id: 1, from: 0, to: 4 }], captions: { source: 'text', reworded: true, lines: [{ text: "Hi, I'm an AI Influencer.", start: 0, end: 2 }] } }, lookupForTest);
  assert.deepStrictEqual(same.errors, ['captions.lines[0] ("Hi, I\'m an AI Influencer.") is what scenes[0] (blob 1) says, word for word. reworded is for other words, such as a translation. Captions of what is said come from the speech: set captions.source to "speech".']);
  const voiceSame = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 3 }], audio: [{ blob_id: 5 }], captions: { source: 'text', reworded: true, lines: [{ text: 'Hello there', start: 0, end: 2 }] } }, lookupForTest);
  assert.ok((voiceSame.errors || []).some((e) => /is what audio\[0\] \(blob 5\) says, word for word/.test(e)), JSON.stringify(voiceSame.errors));
  // It goes with text lines only, and a clip with sound still needs its transcript first.
  assert.ok((rules.normalizePlan({ scenes: [{ blob_id: 1, from: 0, to: 4 }], captions: { source: 'speech', reworded: true } }, lookupForTest).errors || []).some((e) => /^captions\.reworded goes with captions\.source "text"/.test(e)));
  assert.ok((rules.normalizePlan({ scenes: [{ blob_id: 2, from: 0, to: 4 }], captions: { source: 'text', reworded: true, lines: spanish } }, lookupForTest).errors || []).some((e) => /blob 2 has sound but no transcript yet/.test(e)));
  // Ordinary captions keep their lit word.
  const spoken = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 3 }], captions: { source: 'text', lines: spanish } }, lookupForTest).plan;
  assert.strictEqual(rules.captionAt(rules.groupCaptions(rules.captionWords(spoken, () => null), { maxWords: 4 }), 0.1).active, 0);
});

test('words compare without case or punctuation, in any script', function () {
  assert.strictEqual(rules.plainWords("Hi, I'm an AI Influencer."), 'hi im an ai influencer');
  assert.strictEqual(rules.plainWords('¡Hola,   soy un influencer!'), 'hola soy un influencer');
  assert.strictEqual(rules.spokenText({ words: [['Hello,', 0, 0.5], ['world.', 0.6, 1]] }), 'hello world');
  assert.strictEqual(rules.spokenText(null), '');
});

test('a clip started from a video starts at its last frame, or at image_at within its length', function () {
  assert.deepStrictEqual(rules.startFrameTime(5.04, undefined, 315), { time: 5.04 });
  assert.deepStrictEqual(rules.startFrameTime(5.04, '', 315), { time: 5.04 });
  assert.deepStrictEqual(rules.startFrameTime(12, '0:03.5', 7), { time: 3.5 });
  assert.deepStrictEqual(rules.startFrameTime(12, '12.03', 7), { time: 12 });
  assert.deepStrictEqual(rules.startFrameTime(12, '0:30', 7), { error: 'image_at (0:30) is past the end of blob 7 (0:12).' });
  assert.deepStrictEqual(rules.startFrameTime(12, 'soon', 7), { error: 'image_at is not a time.' });
  assert.deepStrictEqual(rules.startFrameTime(0, undefined, 7), { error: 'blob 7 has no length to start from.' });
});

test('a long file is transcribed in pieces cut where it is quiet', function () {
  // A last piece may run a fifth over, so 720 seconds is three pieces and 650 is two.
  const pieces = rules.transcribeChunks(720, (nominal) => nominal - 2, 300);
  assert.deepStrictEqual(pieces, [{ start: 0, end: 298 }, { start: 298, end: 596 }, { start: 596, end: 720 }]);
  assert.deepStrictEqual(rules.transcribeChunks(650, (nominal) => nominal - 2, 300).map((p) => p.end), [298, 650]);
  // A quiet point too far back is ignored, and the cut is made where it was due.
  const fallback = rules.transcribeChunks(1000, () => 10, 300);
  assert.deepStrictEqual(fallback.map((p) => p.end), [300, 600, 900, 1000]);
  assert.deepStrictEqual(rules.transcribeChunks(20, null, 300), [{ start: 0, end: 20 }]);
  assert.strictEqual(rules.quietestTime([0.5, 0.2, 0.01, 0.3], 100, 0.1), 100.25);
});

test('a piece\'s transcript moves to the file\'s time, and reads back by range', function () {
  const piece = rules.transcriptFromResponse({
    text: 'Hello there. Next part.', language: 'en',
    words: [{ word: 'Hello', start: 0.1, end: 0.4 }, { word: ' there.', start: 0.5, end: 0.9 }, { word: '', start: 1, end: 1 }],
    segments: [{ start: 0.1, end: 0.9, text: ' Hello there.' }, { start: 2, end: 3, text: 'Next part.' }]
  }, 300);
  assert.deepStrictEqual(piece.words, [['Hello', 300.1, 300.4], ['there.', 300.5, 300.9]]);
  assert.deepStrictEqual(piece.segments[1], [302, 303, 'Next part.']);
  const read = rules.transcriptText({ segments: piece.segments }, { from: 301 });
  assert.strictEqual(read.text, '[5:02] Next part.');
  const cut = rules.transcriptText({ segments: [[0, 1, 'a'.repeat(30)], [1, 2, 'b'.repeat(30)]] }, { maxChars: 50 });
  assert.strictEqual(cut.more, true);
  assert.strictEqual(cut.shownTo, 1);
  assert.deepStrictEqual(rules.segmentsFromWords([['One', 0, 0.3], ['two.', 0.4, 0.7], ['Three', 0.8, 1]]), [[0, 0.7, 'One two.'], [0.8, 1, 'Three']]);
});

// Entries shaped like OpenRouter's catalogs on 2026-12-10.
const VIDEO_CATALOG_FOR_TEST = [
  { id: 'x-ai/grok-imagine-video-1.5-lite', name: 'Grok Imagine Video 1.5 Lite', supported_durations: [1, 2, 3, 5, 10, 15], supported_resolutions: ['480p', '720p', '1080p'], supported_aspect_ratios: ['16:9', '9:16', '1:1'], supported_frame_images: ['first_frame'], generate_audio: true, pricing_skus: { cents_per_image_input: '1', cents_per_video_output_second_480p: '2', cents_per_video_output_second_720p: '3' } },
  { id: 'google/veo-3.1', name: 'Veo 3.1', supported_durations: [4, 6, 8], supported_resolutions: ['720p', '1080p'], supported_aspect_ratios: ['16:9', '9:16'], generate_audio: true, pricing_skus: { duration_seconds_720p: '0.4' } },
  { id: 'vendor/animate-only', name: 'Animate only', supported_durations: [5], required_input_modalities: ['text', 'image'], pricing_skus: { cents_per_second: '5' } },
  { id: 'vendor/no-durations', name: 'No durations', pricing_skus: {} }
];

test('Settings offers video models that need only a prompt, cheapest first, priced at the size a clip is made at', function () {
  const options = rules.videoModelOptions(VIDEO_CATALOG_FOR_TEST);
  assert.deepStrictEqual(options.map(function (o) { return { id: o.id, label: o.label }; }), [
    { id: 'x-ai/grok-imagine-video-1.5-lite', label: 'Grok Imagine Video 1.5 Lite ($0.03 a second at 720p)' },
    { id: 'google/veo-3.1', label: 'Veo 3.1 ($0.40 a second at 720p)' }
  ]);
  // What each can do, from the catalog alone.
  assert.deepStrictEqual(Object.assign({}, options[0], { label: undefined }), {
    id: 'x-ai/grok-imagine-video-1.5-lite', name: 'Grok Imagine Video 1.5 Lite', label: undefined, perSecond: 0.03, priceText: '$0.03',
    resolution: '720p', tokens: false, startFrame: true, endFrame: false, takesImages: true, sound: 'yes',
    minSeconds: 1, maxSeconds: 15, maxResolution: '1080p', about: ''
  });
  assert.strictEqual(options[1].takesImages, false);
  assert.strictEqual(options[1].endFrame, false);
});

test('a clip\'s price is read at the size and sound it is made with, from every price key OpenRouter uses', function () {
  const priced = function (skus, resolutions, options) { return rules.videoModelPrice({ supported_resolutions: resolutions, pricing_skus: skus }, options || {}); };
  // Veo: sizes named, and a price with and without sound; a clip without sound takes the lower.
  const veo = { duration_seconds_with_audio: '0.08', duration_seconds_without_audio: '0.05', duration_seconds_with_audio_720p: '0.05', duration_seconds_without_audio_720p: '0.03' };
  assert.deepStrictEqual(priced(veo, ['720p', '1080p']), { perSecond: 0.03, resolution: '720p', tokens: false });
  assert.strictEqual(priced(veo, ['720p', '1080p'], { sound: true }).perSecond, 0.05);
  // At a size no key names, the unsized price is the model's base price.
  assert.strictEqual(priced(veo, ['720p', '1080p'], { resolution: '1080p' }).perSecond, 0.05);
  // Gemini Omni is priced only with sound, so that is its price without sound too.
  assert.strictEqual(priced({ duration_seconds_with_audio: '0.104', duration_seconds_with_audio_720p: '0.0695' }, ['720p', '1080p']).perSecond, 0.0695);
  // Cents, per size: Grok.
  assert.strictEqual(priced({ cents_per_image_input: '0.2', cents_per_video_output_second_480p: '5', cents_per_video_output_second_720p: '7' }, ['480p', '720p']).perSecond, 0.07);
  // A model that does not make 720p is priced at its smallest size, as a clip asks for.
  const hailuoMax = priced({ duration_seconds: '0.08', duration_seconds_480p: '0.05', duration_seconds_768p: '0.08' }, ['768p', '480p']);
  assert.deepStrictEqual([hailuoMax.perSecond, hailuoMax.resolution], [0.05, '480p']);
  // One unsized price (Runway, MiniMax H3), and a low and a high tier (FLUX 3.1): the lower.
  assert.strictEqual(priced({ cents_per_second_output: '12' }, ['720p']).perSecond, 0.12);
  assert.strictEqual(priced({ cents_per_second_output_low_720p: '6', cents_per_second_output_high_720p: '10', cents_per_second_reference_low_720p: '2' }, ['720p', '1080p']).perSecond, 0.06);
  // Reference, input, continuation and minimum prices are never the price of a second of output.
  assert.strictEqual(priced({ reference_duration_seconds_480p: '0.025', input_video_seconds_480p: '0.05', cents_per_second_video_continuation_720p: '9', minimum_cents_per_generation: '56' }, ['480p']).perSecond, null);
  // Seedance is priced by video tokens, and says so.
  assert.deepStrictEqual(priced({ video_tokens: '0.000007', video_tokens_without_audio: '0.000007' }, ['480p', '720p']), { perSecond: null, resolution: '720p', tokens: true });
  // The size a clip is made at when none is asked for, as videoClipRequest sends it.
  assert.strictEqual(rules.defaultClipResolution({ supported_resolutions: ['2K'] }), '2K');
  assert.strictEqual(rules.defaultClipResolution({}), '720p');
  assert.strictEqual(rules.videoClipRequest({ id: 'm', supported_resolutions: ['768p', '480p'] }, { prompt: 'x' }).body.resolution, '480p');
});

test('Settings offers speech-to-text models with word times, and music models with their price', function () {
  const withWords = { id: 'openai/whisper-1', name: 'Whisper', output_modalities: [{ supported_parameters: { timestamp_granularities: { items: { values: ['word', 'segment'] } } } }] };
  const segmentsOnly = { id: 'vendor/stt', name: 'Segments only', output_modalities: [{ supported_parameters: { timestamp_granularities: { items: { values: ['segment'] } } } }] };
  assert.deepStrictEqual(rules.transcriptionModelOptions([segmentsOnly, withWords]), [{ id: 'openai/whisper-1', label: 'Whisper' }]);
  const music = rules.musicModelOptions([
    { id: 'google/lyria-3-clip-preview', name: 'Lyria 3 Clip', description: 'Makes 30-second clips. $0.04 per clip.', architecture: { output_modalities: ['audio', 'text'] } },
    { id: 'openai/gpt-audio', name: 'GPT Audio', description: 'Speech in and out.', architecture: { output_modalities: ['audio', 'text'] } },
    { id: 'vendor/song-text', name: 'Song lyrics', description: 'Writes songs.', architecture: { output_modalities: ['text'] } }
  ]);
  assert.deepStrictEqual(music, [{ id: 'google/lyria-3-clip-preview', label: 'Lyria 3 Clip ($0.04 a clip)' }]);
});

// The transcription catalog has no prices; they come from the general model list, mostly per
// second of sound and Microsoft's per hour. Checked against the old code, which showed no price, and
// against reading every price as per second, which put Microsoft's at $360 an hour and last.
test('speech-to-text options show a price an hour from the general list, cheapest first', function () {
  const timed = function (id, name) {
    return { id: id, name: name, output_modalities: [{ supported_parameters: { timestamp_granularities: { items: { values: ['word'] } } } }] };
  };
  const catalog = [
    timed('openai/whisper-1', 'Whisper 1'),
    timed('microsoft/mai-transcribe-2.5', 'MAI-Transcribe 2.5'),
    timed('qwen/qwen3-asr-0.6b', 'Qwen3 ASR 0.6B'),
    timed('vendor/free', 'Free STT'),
    timed('vendor/tokens', 'Token STT'),
    timed('vendor/unlisted', 'Unlisted STT')
  ];
  const priced = [
    { id: 'openai/whisper-1', pricing: { prompt: '0.0001', completion: '0' } },
    { id: 'microsoft/mai-transcribe-2.5', pricing: { prompt: '0.1', completion: '0' } },
    { id: 'qwen/qwen3-asr-0.6b', pricing: { prompt: '0.00000333', completion: '0' } },
    { id: 'vendor/free', pricing: { prompt: '0', completion: '0' } },
    { id: 'vendor/tokens', pricing: { prompt: '0.0000025', completion: '0.00001' } }
  ];
  assert.deepStrictEqual(rules.transcriptionModelOptions(catalog, priced).map(function (option) { return option.label; }), [
    'Free STT (free)',
    'Qwen3 ASR 0.6B ($0.012 an hour)',
    'MAI-Transcribe 2.5 ($0.10 an hour)',
    'Whisper 1 ($0.36 an hour)',
    'Token STT ($2.50 in, $10 out per million tokens)',
    'Unlisted STT'
  ]);
});

test('a clip request fits the model: the nearest length, a size it makes, and sound only when asked', function () {
  const grok = VIDEO_CATALOG_FOR_TEST[0];
  const made = rules.videoClipRequest(grok, { prompt: 'A calm sea', duration: 4, aspect_ratio: '9:16' });
  assert.deepStrictEqual(made.body, { model: grok.id, prompt: 'A calm sea', duration: 3, aspect_ratio: '9:16', resolution: '720p', generate_audio: false });
  const framed = rules.videoClipRequest(grok, { prompt: 'Animate it', firstFrameUrl: 'data:image/png;base64,AAAA', sound: true });
  assert.strictEqual(framed.body.frame_images[0].frame_type, 'first_frame');
  assert.strictEqual(framed.body.generate_audio, true);
  const veo = VIDEO_CATALOG_FOR_TEST[1];
  const refused = rules.videoClipRequest(veo, { prompt: 'x', aspect_ratio: '1:1', resolution: '480p', firstFrameUrl: 'data:image/png;base64,AAAA' });
  assert.deepStrictEqual(refused.errors, [
    'This model makes 16:9, 9:16 clips, not 1:1.',
    'This model makes 720p, 1080p, not 480p.',
    'This model cannot start a clip from an image.'
  ]);
  assert.deepStrictEqual(rules.videoClipRequest(grok, { prompt: '' }).errors, ['prompt is empty. Say what the clip should show.']);
});

test('a clip ends on a picture only on a model that says it can, and references never go with a frame', function () {
  const wan = { id: 'alibaba/wan-3.0', supported_durations: [5], supported_aspect_ratios: ['16:9', '9:16'], supported_frame_images: ['first_frame', 'last_frame'], input_modalities: [{ type: 'text' }, { type: 'image', supported_inputs: { role: { type: 'enum', values: ['first_frame', 'last_frame'] } } }] };
  const grok = VIDEO_CATALOG_FOR_TEST[0];
  const veo = VIDEO_CATALOG_FOR_TEST[1];
  const rolesOnly = { id: 'vendor/roles', input_modalities: [{ type: 'image', supported_inputs: { role: { values: ['first_frame', 'last_frame'] } } }] };
  const anyImage = { id: 'vendor/any-image', input_modalities: [{ type: 'image' }] };
  assert.strictEqual(rules.videoModelTakesLastFrame(wan), true);
  assert.strictEqual(rules.videoModelTakesLastFrame(grok), false);
  assert.strictEqual(rules.videoModelTakesLastFrame(rolesOnly), true);
  // An image input with no roles starts a clip but is not trusted to end one.
  assert.strictEqual(rules.videoModelTakesFirstFrame(anyImage), true);
  assert.strictEqual(rules.videoModelTakesLastFrame(anyImage), false);
  // Both ends, first then last.
  const both = rules.videoClipRequest(wan, { prompt: 'She walks back in', aspect_ratio: '16:9', firstFrameUrl: 'data:image/jpeg;base64,AAAA', lastFrameUrl: 'data:image/jpeg;base64,BBBB' });
  assert.deepStrictEqual(both.body.frame_images, [
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' }, frame_type: 'first_frame' },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,BBBB' }, frame_type: 'last_frame' }
  ]);
  const endOnly = rules.videoClipRequest(wan, { prompt: 'x', aspect_ratio: '16:9', lastFrameUrl: 'data:image/jpeg;base64,BBBB' });
  assert.deepStrictEqual(endOnly.body.frame_images.map(function (f) { return f.frame_type; }), ['last_frame']);
  assert.deepStrictEqual(rules.videoClipRequest(grok, { prompt: 'x', lastFrameUrl: 'data:image/jpeg;base64,BBBB' }).errors, ['This model cannot end a clip on an image.']);
  // References: their own field, up to three, never with a frame, and only to a model that takes pictures.
  const matched = rules.videoClipRequest(wan, { prompt: 'The woman in the first picture', aspect_ratio: '16:9', referenceUrls: ['data:image/jpeg;base64,CCCC', 'data:image/jpeg;base64,DDDD'] });
  assert.deepStrictEqual(matched.body.input_references, [
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,CCCC' } },
    { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,DDDD' } }
  ]);
  assert.strictEqual(matched.body.frame_images, undefined);
  const paired = rules.videoClipRequest(wan, { prompt: 'x', aspect_ratio: '16:9', firstFrameUrl: 'data:image/jpeg;base64,AAAA', referenceUrls: ['data:image/jpeg;base64,CCCC'] });
  assert.strictEqual(paired.errors.length, 1);
  assert.match(paired.errors[0], /^references cannot be sent with image_blob_id or end_blob_id/);
  assert.deepStrictEqual(rules.videoClipRequest(wan, { prompt: 'x', aspect_ratio: '16:9', referenceUrls: ['a', 'b', 'c', 'd'] }).errors, ['At most 3 references.']);
  assert.deepStrictEqual(rules.videoClipRequest(veo, { prompt: 'x', aspect_ratio: '16:9', referenceUrls: ['a'] }).errors, ['This model takes no pictures.']);
  assert.strictEqual(rules.videoClipRequest(anyImage, { prompt: 'x', aspect_ratio: '9:16', referenceUrls: ['a'] }).body.input_references.length, 1);
});

test('a clip ends on a video\'s first frame by default, and a reference from a video needs its moment', function () {
  assert.deepStrictEqual(rules.frameTime(12, undefined, 7, { field: 'end_at', fallback: 'first' }), { time: 0 });
  assert.deepStrictEqual(rules.frameTime(12, '0:08', 7, { field: 'end_at', fallback: 'first' }), { time: 8 });
  assert.deepStrictEqual(rules.frameTime(12, '0:30', 7, { field: 'end_at', fallback: 'first' }), { error: 'end_at (0:30) is past the end of blob 7 (0:12).' });
  assert.deepStrictEqual(rules.frameTime(12, '', 7, { field: 'references[0].at', fallback: 'none' }), { error: 'references[0].at is needed with a video: the moment of blob 7 to use. Look at it first to find one.' });
  assert.deepStrictEqual(rules.frameTime(0, '1', 7, { field: 'end_at', fallback: 'first' }), { error: 'blob 7 has no length to take a frame from.' });
  // The start keeps its last-frame default and its wording.
  assert.deepStrictEqual(rules.frameTime(12, undefined, 7, {}), { time: 12 });
  assert.deepStrictEqual(rules.startFrameTime(0, undefined, 7), { error: 'blob 7 has no length to start from.' });
});

test('an attachment is described by what never changes, so an earlier message reads the same', function () {
  const row = { id: 12, name: 'talk.mp4', kind: 'video', media: { duration: 65.5, hasVideo: true, hasAudio: true, width: 1920, height: 1080, poster: 'data:image/jpeg;base64,AAAA' } };
  const before = rules.attachmentAttrs(row);
  assert.deepStrictEqual(before, { name: 'talk.mp4', blob_id: '12', duration: '1:05.5', size: '1920x1080', sound: 'yes' });
  // A transcript added later, and a new poster, must not change it.
  const after = rules.attachmentAttrs(Object.assign({}, row, { transcript: { words: [['hi', 0, 1]] }, media: Object.assign({}, row.media, { poster: 'data:image/jpeg;base64,BBBB' }) }));
  assert.deepStrictEqual(after, before);
  assert.deepStrictEqual(rules.attachmentAttrs({ id: 4, name: 'song.mp3', kind: 'generated_audio', media: { duration: 30, hasAudio: true } }), { name: 'song.mp3', blob_id: '4', duration: '0:30' });
});

test('a colour card needs no file, takes a name or a hex colour and a second one, and is checked', function () {
  const made = rules.normalizePlan({ scenes: [{ color: 'navy', color2: '#123', duration: 2 }, { blob_id: 3, duration: 2 }] }, lookupForTest);
  assert.ok(made.plan, JSON.stringify(made.errors));
  assert.deepStrictEqual(made.plan.scenes[0], { type: 'color', color: '#0B1F3A', color2: '#112233', duration: 2, transition: 'cut', overlap: 0, outStart: 0 });
  assert.strictEqual(made.plan.duration, 4);
  const refused = rules.normalizePlan({ scenes: [{}, { color: 'mauve' }, { color: 'red', color2: 'teal' }, { color: 'red', duration: 25 }] }, lookupForTest);
  assert.deepStrictEqual(refused.errors.map(function (error) { return error.split(':')[0]; }), ['scenes[0]', 'scenes[1]', 'scenes[2]', 'scenes[3]']);
  assert.ok(/give a blob_id, or a color/.test(refused.errors[0]));
  assert.ok(/colour name \(white, black/.test(refused.errors[1]));
  assert.ok(/from 0.2 to 20 seconds/.test(refused.errors[3]));
});

test('a slide or a wipe overlaps two scenes as a dissolve does, and an unknown transition is refused', function () {
  const made = rules.normalizePlan({ scenes: [{ blob_id: 3, duration: 3, transition: 'slide' }, { blob_id: 3, duration: 3, transition: 'slide' }, { color: 'black', duration: 3, transition: 'wipe' }] }, lookupForTest);
  assert.ok(made.plan, JSON.stringify(made.errors));
  assert.deepStrictEqual(made.plan.scenes.map(function (scene) { return [scene.transition, scene.overlap, scene.outStart]; }), [['fade', 0, 0], ['slide', 0.5, 2.5], ['wipe', 0.5, 5]]);
  assert.strictEqual(made.plan.duration, 8);
  const refused = rules.normalizePlan({ scenes: [{ blob_id: 3, transition: 'crossfade' }] }, lookupForTest);
  assert.deepStrictEqual(refused.errors, ['scenes[0]: transition must be cut, fade, dissolve, slide or wipe.']);

  assert.deepStrictEqual(rules.transitionMix('slide', 0.5), { alpha: 1, baseX: -0.5, incomingX: 0.5, wipe: 1 });
  assert.deepStrictEqual(rules.transitionMix('wipe', 0.5), { alpha: 1, baseX: 0, incomingX: 0, wipe: 0.5 });
  assert.deepStrictEqual(rules.transitionMix('dissolve', 0.25), { alpha: 0.25, baseX: 0, incomingX: 0, wipe: 1 });
  assert.deepStrictEqual(rules.transitionMix('slide', 1), { alpha: 1, baseX: -1, incomingX: 0, wipe: 1 });
});

test('a text has a style, a subtitle, an entrance and an extra large size; a banner comes in from the left at the bottom', function () {
  const made = rules.normalizePlan({
    scenes: [{ color: 'black', duration: 6 }],
    texts: [
      { text: 'Ada Obi', subtitle: 'Head of Design', style: 'banner', start: 1, end: 5 },
      { text: 'Welcome', size: 'xlarge', position: 'center', animate: 'pop', end: 2 },
      { text: 'Plain', end: 2 }
    ]
  }, lookupForTest);
  assert.ok(made.plan, JSON.stringify(made.errors));
  const banner = made.plan.texts[0];
  assert.deepStrictEqual([banner.style, banner.position, banner.animate, banner.subtitle, banner.accent], ['banner', 'bottom', 'slide', 'Head of Design', '#FFD60A']);
  assert.deepStrictEqual([made.plan.texts[1].size, made.plan.texts[1].animate], ['xlarge', 'pop']);
  assert.deepStrictEqual([made.plan.texts[2].style, made.plan.texts[2].position, made.plan.texts[2].animate, made.plan.texts[2].subtitle], ['plain', 'top', 'fade', '']);
  const refused = rules.normalizePlan({ scenes: [{ color: 'black' }], texts: [{ text: 'a', style: 'ticker' }, { text: 'b', animate: 'spin' }, { text: 'c', size: 'huge' }], captions: { size: 'xlarge' } }, lookupForTest);
  assert.deepStrictEqual(refused.errors, [
    'captions.size must be small, medium or large.',
    'texts[0]: style must be plain or banner.',
    'texts[1]: animate must be fade, rise, pop, slide, type or none.',
    'texts[2]: size must be small, medium, large or xlarge.'
  ]);
});

test('fade is the 0.2-second fade texts always had; the other entrances move in and every one but none fades out', function () {
  const item = (animate) => ({ text: 'Hello there', start: 1, end: 4, animate: animate });
  [1, 1.05, 1.1, 1.3, 2.5, 3.85, 3.95].forEach(function (t) {
    const old = Math.max(0, Math.min(1, (t - 1) / 0.2, (4 - t) / 0.2));
    assert.ok(Math.abs(rules.textMotion(item('fade'), t).alpha - old) < 1e-9, 'fade at ' + t);
  });
  assert.deepStrictEqual(rules.textMotion(item('none'), 1), { alpha: 1, dx: 0, dy: 0, scale: 1, chars: -1 });
  assert.strictEqual(rules.textMotion(item('none'), 3.99).alpha, 1);
  const rise = [1.05, 1.2, 1.5].map(function (t) { return rules.textMotion(item('rise'), t).dy; });
  assert.ok(rise[0] > rise[1] && rise[1] > rise[2] && rise[2] === 0, JSON.stringify(rise));
  assert.ok(rules.textMotion(item('slide'), 1.1).dx < 0);
  assert.strictEqual(rules.textMotion(item('slide'), 1.6).dx, 0);
  const pops = [1, 1.25, 1.35, 1.5].map(function (t) { return rules.textMotion(item('pop'), t).scale; });
  assert.ok(Math.abs(pops[0] - 0.6) < 1e-9 && Math.max.apply(null, pops) > 1 && pops[3] === 1, 'pop grows past full size and settles: ' + JSON.stringify(pops));
  const typed = [1, 1.1, 1.3, 1.5].map(function (t) { return rules.textMotion(item('type'), t).chars; });
  assert.deepStrictEqual(typed, [0, 3, 8, -1]);
  ['rise', 'pop', 'slide', 'type'].forEach(function (animate) {
    assert.ok(rules.textMotion(item(animate), 3.9).alpha < 1, animate + ' fades out');
    assert.strictEqual(rules.textMotion(item(animate), 4).alpha, 0);
  });
});

test('a made video keeps its plan as written, says where each scene sits, and names the blobs it uses', function () {
  const planIn = { title: 'reel', scenes: [{ color: 'black', duration: 2 }, { blob_id: 7, from: 1, to: 5, transition: 'dissolve', volume: 0 }, { blob_id: 3, duration: 3, transition: 'wipe' }], audio: [{ blob_id: 4 }] };
  const saved = rules.recipe(planIn);
  assert.deepStrictEqual(saved, planIn);
  assert.notStrictEqual(saved, planIn);
  assert.strictEqual(rules.recipe({ scenes: [{ color: 'black', note: 'x'.repeat(rules.LIMITS.recipeChars) }] }), null);
  assert.deepStrictEqual(rules.recipeBlobIds(planIn), [3, 4, 7]);
  const made = rules.normalizePlan(planIn, lookupForTest);
  assert.ok(made.plan, JSON.stringify(made.errors));
  assert.deepStrictEqual(rules.recipeTimeline(made.plan), [
    { scene: 0, at: '0:00', until: '0:02', color: '#000000' },
    { scene: 1, at: '0:01.5', until: '0:05.5', blob_id: 7, from: '0:01', to: '0:05', transition: 'dissolve' },
    { scene: 2, at: '0:05', until: '0:08', blob_id: 3, transition: 'wipe' }
  ]);
});
