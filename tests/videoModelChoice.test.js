// Which video clip models suit a goal, which to offer when a clip needed something the chosen
// model can't do, and the notes of which models took pictures of people
// (shared/videoModelChoice.js).
//
// Checked against copies with one thing changed each: with an untried model treated as one that
// took pictures, the offer test fails, since it would offer a model never tried, and it fails too
// with a model priced by tokens offered; with a refused
// model kept under "keep a person the same", the goal test fails; with notes kept without a cap,
// the merge test fails.

const test = require('node:test');
const assert = require('node:assert');

const choice = require('../shared/videoModelChoice.js');

const OPTIONS_FOR_TEST = [
  { id: 'cheap/first-only', name: 'First only', perSecond: 0.03, startFrame: true, endFrame: false, takesImages: true, sound: 'yes' },
  { id: 'cheap/both', name: 'Both', perSecond: 0.05, startFrame: true, endFrame: true, takesImages: true, sound: 'maybe' },
  { id: 'mid/both-tried', name: 'Both, tried', perSecond: 0.1, startFrame: true, endFrame: true, takesImages: true, sound: 'no' },
  { id: 'dear/pictures', name: 'Pictures', perSecond: 0.2, startFrame: true, endFrame: false, takesImages: true, sound: 'yes' },
  { id: 'dear/no-images', name: 'No images', perSecond: 0.3, startFrame: false, endFrame: false, takesImages: false, sound: 'yes' },
  { id: 'tokens/both', name: 'By tokens', perSecond: null, startFrame: true, endFrame: true, takesImages: true, sound: 'yes' }
];
const NOTES_FOR_TEST = {
  'mid/both-tried': { pictures: 'refused', at: '2026-12-11T01:00:00.000Z' },
  'dear/pictures': { pictures: 'accepted', at: '2026-12-11T02:00:00.000Z' },
  'junk/model': { pictures: 'maybe', at: 'x' }
};

test('a note reads as accepted, refused, or nothing', function () {
  assert.strictEqual(choice.pictureNote(NOTES_FOR_TEST, 'dear/pictures'), 'accepted');
  assert.strictEqual(choice.pictureNote(NOTES_FOR_TEST, 'mid/both-tried'), 'refused');
  assert.strictEqual(choice.pictureNote(NOTES_FOR_TEST, 'junk/model'), '');
  assert.strictEqual(choice.pictureNote(NOTES_FOR_TEST, 'cheap/both'), '');
  assert.strictEqual(choice.pictureNote(null, 'cheap/both'), '');
  assert.strictEqual(choice.pictureNote(NOTES_FOR_TEST, 'constructor'), '');
});

test('each goal keeps the models that can do it, and a refusal of pictures takes a model out', function () {
  const fitting = function (goal) {
    return OPTIONS_FOR_TEST.filter(function (o) { return choice.fitsGoal(o, goal, choice.pictureNote(NOTES_FOR_TEST, o.id)); }).map(function (o) { return o.id; });
  };
  assert.deepStrictEqual(fitting('continue'), ['cheap/both', 'mid/both-tried', 'tokens/both']);
  // Untried models that take images stay in; the one that refused, and one taking no images, do not.
  assert.deepStrictEqual(fitting('person'), ['cheap/first-only', 'cheap/both', 'dear/pictures', 'tokens/both']);
  // "Sound" means the catalog says the model makes it, not that the model decides.
  assert.deepStrictEqual(fitting('sound'), ['cheap/first-only', 'dear/pictures', 'dear/no-images', 'tokens/both']);
  assert.deepStrictEqual(choice.GOALS, ['continue', 'person', 'sound']);
});

test('a switch offers only models known to do what the clip needed, with a price a second, never the current one', function () {
  const ids = function (list) { return list.map(function (o) { return o.id; }); };
  // The model priced by tokens can end on a frame but is left to the chooser.
  assert.deepStrictEqual(ids(choice.choices(OPTIONS_FOR_TEST, NOTES_FOR_TEST, 'end_frame', 'cheap/first-only', 3)), ['cheap/both', 'mid/both-tried']);
  assert.deepStrictEqual(ids(choice.choices(OPTIONS_FOR_TEST, NOTES_FOR_TEST, 'end_frame', 'cheap/both', 1)), ['mid/both-tried']);
  // Pictures: only a model that accepted them. Untried ones are left to the chooser.
  assert.deepStrictEqual(ids(choice.choices(OPTIONS_FOR_TEST, NOTES_FOR_TEST, 'pictures', 'cheap/both', 3)), ['dear/pictures']);
  assert.deepStrictEqual(ids(choice.choices(OPTIONS_FOR_TEST, {}, 'pictures', '', 3)), []);
  assert.deepStrictEqual(ids(choice.choices(OPTIONS_FOR_TEST, NOTES_FOR_TEST, 'something', '', 3)), []);
  assert.strictEqual(choice.meetsNeed(OPTIONS_FOR_TEST[1], {}, 'end_frame'), true);
  assert.strictEqual(choice.meetsNeed(OPTIONS_FOR_TEST[3], NOTES_FOR_TEST, 'pictures'), true);
  assert.strictEqual(choice.meetsNeed(OPTIONS_FOR_TEST[0], NOTES_FOR_TEST, 'pictures'), false);
  assert.strictEqual(choice.meetsNeed(null, NOTES_FOR_TEST, 'end_frame'), false);
});

test('a note replaces the model\'s last one, drops anything that is not a note, and keeps the newest', function () {
  const merged = choice.mergeNote(NOTES_FOR_TEST, 'mid/both-tried', 'accepted', '2026-12-11T03:00:00.000Z', 200);
  assert.deepStrictEqual(merged, {
    'dear/pictures': { pictures: 'accepted', at: '2026-12-11T02:00:00.000Z' },
    'mid/both-tried': { pictures: 'accepted', at: '2026-12-11T03:00:00.000Z' }
  });
  const capped = choice.mergeNote(merged, 'new/model', 'refused', '2026-12-11T04:00:00.000Z', 2);
  assert.deepStrictEqual(Object.keys(capped).sort(), ['mid/both-tried', 'new/model']);
  // A message that is not a note changes nothing but the clean-up.
  assert.deepStrictEqual(choice.mergeNote(merged, 'x/y', 'maybe', '2026-12-11T05:00:00.000Z', 200), merged);
  assert.deepStrictEqual(choice.mergeNote(null, '', 'accepted', 'now', 200), {});
});
