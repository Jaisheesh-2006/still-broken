const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/isBetween'));

test('isBetween includes the start and end dates by default', () => {
  const START_DATE = '2020-10-01';
  const END_DATE = '2020-10-30';

  const candidates = ['2020-09-30', '2020-10-01', '2020-10-30', '2020-10-31'];
  const inside = candidates.filter((d) => dayjs(d).isBetween(START_DATE, END_DATE));

  assert.deepEqual(inside, ['2020-10-01', '2020-10-30']);
});
