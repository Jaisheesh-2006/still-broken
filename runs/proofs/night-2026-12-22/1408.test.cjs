const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('chained tz(Etc/GMT-6, false) then tz(Etc/GMT-6, true) keeps hour and +06:00', () => {
  const fmt = 'HH:mm DD MMM YY Z';
  let date = dayjs('2021-03-17T09:00:00Z').utcOffset(-240);
  assert.equal(date.format(fmt), '05:00 17 Mar 21 -04:00');
  date = date.tz('Etc/GMT-6', false);
  assert.equal(date.format(fmt), '15:00 17 Mar 21 +06:00');
  date = date.tz('Etc/GMT-6', true);
  assert.equal(date.format(fmt), '05:00 17 Mar 21 +06:00');
});
