const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/isSameOrBefore'));
dayjs.extend(require('dayjs/plugin/isSameOrAfter'));

test('dayjs("2019-01-25").format() returns the default ISO-like string', () => {
  // The global locale lacks month and weekday names, so format() reads undefined names.
  dayjs.locale({ name: 'issue-1188-no-names' });

  let result;
  let error = null;
  try {
    result = dayjs('2019-01-25').format();
  } catch (e) {
    error = e;
  }

  assert.equal(error, null, `format() threw: ${error}`);
  assert.equal(typeof result, 'string');
  assert.equal(result.slice(0, 19), '2019-01-25T00:00:00');
});
