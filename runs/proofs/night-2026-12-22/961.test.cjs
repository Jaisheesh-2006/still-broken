const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
require('dayjs/locale/la');

test('Latin locale "la" names weekdays like the issue (variant C)', () => {
  const expected = [
    'Dominica',
    'feria secunda',
    'feria tertia',
    'feria quarta',
    'feria quinta',
    'feria sexta',
    'Sabbato',
  ];
  // 2020-01-05 is a Sunday
  const actual = [0, 1, 2, 3, 4, 5, 6].map((i) => (
    dayjs('2020-01-05').add(i, 'day').locale('la').format('dddd')
  ));
  assert.deepEqual(actual, expected);
});
