const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz("Asia/Tokyo", true) reuses the UTC clock time (2021/4, 04/30 15:00 JST)', () => {
  const sampleDate = new Date('2021-05-01T00:00:00+09:00');

  assert.equal(dayjs(sampleDate).tz('Asia/Tokyo').format('YYYY/M'), '2021/5');
  assert.equal(
    dayjs(sampleDate).tz('Asia/Tokyo').toDate().getTime(),
    Date.UTC(2021, 3, 30, 15, 0, 0)
  );

  assert.equal(dayjs(sampleDate).tz('Asia/Tokyo', true).format('YYYY/M'), '2021/4');
  assert.equal(
    dayjs(sampleDate).tz('Asia/Tokyo', true).toDate().getTime(),
    Date.UTC(2021, 3, 30, 6, 0, 0)
  );
});
