const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz(zone, true) keeps the local time of the original date in the target zone', () => {
  const sampleDate = new Date('2021-05-01T00:00:00+09:00');

  // Plain tz converts the instant: 2021/5 in Tokyo, same instant.
  assert.equal(dayjs(sampleDate).tz('Asia/Tokyo').format('YYYY/M'), '2021/5');
  assert.equal(dayjs(sampleDate).tz('Asia/Tokyo').toDate().getTime(), 1619794800000);

  // keepLocalTime: the wall-clock time of the original (system-zone) date is kept,
  // and only the zone changes.
  const localString = dayjs(sampleDate).format('YYYY-MM-DD HH:mm:ss');
  const kept = dayjs(sampleDate).tz('Asia/Tokyo', true);
  assert.equal(kept.format('YYYY-MM-DD HH:mm:ss'), localString);
  assert.equal(kept.format('YYYY/M'), dayjs(sampleDate).format('YYYY/M'));
  assert.equal(
    kept.toDate().getTime(),
    dayjs.tz(localString, 'Asia/Tokyo').toDate().getTime()
  );
});
