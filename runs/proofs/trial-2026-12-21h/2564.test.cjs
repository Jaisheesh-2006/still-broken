const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('dayjs.tz(...).add(1, month) keeps the day of the month', () => {
  dayjs.tz.setDefault('UTC');

  assert.equal(
    dayjs.tz('2024-01-15').add(1, 'month').toISOString(),
    '2024-02-15T00:00:00.000Z'
  );

  [
    ['America/Sao_Paulo', '2024-02-15T03:00:00.000Z'],
    ['America/New_York', '2024-02-15T05:00:00.000Z'],
    ['Asia/Tokyo', '2024-02-14T15:00:00.000Z']
  ].forEach(([zone, expected]) => {
    assert.equal(dayjs.tz('2024-01-15', zone).add(1, 'month').toISOString(), expected);
  });
});
