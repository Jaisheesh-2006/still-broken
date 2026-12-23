const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const badMutable = require('dayjs/plugin/badMutable');

test('badMutable keeps timezone after startOf', () => {
  dayjs.extend(utc);
  dayjs.extend(timezone);
  dayjs.extend(badMutable);

  const badDayUTC = dayjs.tz('2020-01-01', 'Europe/London');
  const badDayBrazil = dayjs.tz(badDayUTC, 'America/Sao_Paulo').startOf('day');

  assert.equal(badDayUTC.format('YYYY-MM-DD HH:mm:ss'), '2020-01-01 00:00:00');
  assert.equal(badDayBrazil.format('YYYY-MM-DD HH:mm:ss'), '2019-12-31 00:00:00');
});
