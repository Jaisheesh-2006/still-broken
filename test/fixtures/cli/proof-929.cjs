'use strict';
// Stand-in for a saved reproducing test. The CLI tests never run it: runRepro is always a fake.
const assert = require('node:assert/strict');

assert.equal(1 + 1, 2);
