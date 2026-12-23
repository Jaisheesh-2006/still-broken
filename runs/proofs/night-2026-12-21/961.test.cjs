const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

try {
  require('dayjs/locale/la');
} catch {
  // locale missing: the assertion below reports it
}

test('Latin locale "la" names weekdays as in the issue', () => {
  const expected = ('Dominica-feria secunda-feria tertia-feria quarta-'
    + 'feria quinta-feria sexta-Sabbato').split('-');
  // 2020-01-05 is a Sunday
  const sunday = dayjs('2020-01-05');
  const actual = [0, 1, 2, 3, 4, 5, 6].map(
    (i) => sunday.add(i, 'day').locale('la').format('dddd')
  );
  assert.deepEqual(actual, expected);
});
