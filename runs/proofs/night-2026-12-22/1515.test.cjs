const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));

test('adding a one month duration to 2020-10-01 gives 2020-11-01', () => {
  const result = dayjs('2020-10-01').add(dayjs.duration(1, 'months'));
  assert.equal(result.format('YYYY-MM-DD'), dayjs('2020-11-01').format('YYYY-MM-DD'));
});
