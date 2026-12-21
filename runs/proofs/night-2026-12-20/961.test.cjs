const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('Latin locale "la" exists and uses the weekday names from the issue', () => {
  let loaded = false;
  try {
    require('dayjs/locale/la');
    loaded = true;
  } catch (e) {
    loaded = false;
  }
  assert.equal(loaded, true, 'dayjs/locale/la should exist');

  const expected = 'Dominica-feria secunda-feria tertia-feria quarta-feria quinta-feria sexta-Sabbato'.split('-');
  // 2020-01-05 is a Sunday
  const actual = expected.map((_, i) => dayjs('2020-01-05').add(i, 'day').locale('la').format('dddd'));
  assert.deepEqual(actual, expected);
});
