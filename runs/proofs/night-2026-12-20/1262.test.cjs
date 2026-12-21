const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('endOf month in Europe/Prague respects daylight saving', () => {
  assert.equal(
    dayjs('2021-02-25T22:00:00.000Z').tz('Europe/Prague').endOf('month').toISOString(),
    '2021-02-28T22:59:59.999Z'
  );
  assert.equal(
    dayjs('2021-03-25T22:00:00.000Z').tz('Europe/Prague').endOf('month').toISOString(),
    '2021-03-31T21:59:59.999Z'
  );
});
