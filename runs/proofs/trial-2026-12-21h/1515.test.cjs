const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/duration'));

test('adding a one month duration moves 2020-10-01 to 2020-11-01', () => {
  const result = dayjs('2020-10-01').add(dayjs.duration(1, 'months'));
  assert.equal(result.format('YYYY-MM-DD'), '2020-11-01');
});
