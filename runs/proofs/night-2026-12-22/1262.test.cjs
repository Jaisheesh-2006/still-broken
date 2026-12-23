const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');

dayjs.extend(utc);
dayjs.extend(timezone);

test('endOf month in Europe/Prague respects daylight saving', () => {
  const feb = dayjs('2021-02-25T22:00:00.000Z').tz('Europe/Prague').endOf('month');
  assert.equal(feb.toISOString(), '2021-02-28T22:59:59.999Z');

  const mar = dayjs('2021-03-25T22:00:00.000Z').tz('Europe/Prague').endOf('month');
  assert.equal(mar.toISOString(), '2021-03-31T21:59:59.999Z');
});
