// Reads and writes the timing history in tests/.timings/, one file per runner. The folder is
// ignored by git, since times belong to the machine that took them, and the extension package
// leaves out tests/, so it never ships.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const rules = require('./timingRules.js');

const DIR_FOR_TIMING_STORE = path.join(__dirname, '..', '.timings');

function fileFor(name) {
  return path.join(DIR_FOR_TIMING_STORE, name + '.json');
}

// Returns { history, note }. note says why the history started empty, when it was unreadable.
function load(name) {
  let text = '';
  try {
    text = fs.readFileSync(fileFor(name), 'utf8');
  } catch (err) {
    return { history: rules.emptyHistory(), note: '' };
  }
  try {
    return { history: rules.normalizeHistory(JSON.parse(text)), note: '' };
  } catch (err) {
    return { history: rules.emptyHistory(), note: 'The timing history in ' + path.relative(process.cwd(), fileFor(name)) + ' could not be read, so it starts again.' };
  }
}

// Written to a temporary file and renamed, so a run stopped halfway leaves the old history whole.
function save(name, history) {
  fs.mkdirSync(DIR_FOR_TIMING_STORE, { recursive: true });
  const target = fileFor(name);
  const temporary = target + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(history));
  fs.renameSync(temporary, target);
}

module.exports = { load, save };
