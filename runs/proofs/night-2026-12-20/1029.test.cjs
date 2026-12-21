const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/weekOfYear'));

const NY = 'America/New_York';

test('issue 1029: timezone, utcOffset and week() results do not depend on the system zone', () => {
  // test/plugin/timezone.test.js: DST cases
  const cases = [
    ['2012-03-11 01:59:59', '2012-03-11T01:59:59-05:00', -300],
    ['2012-03-11 02:00:00', '2012-03-11T03:00:00-04:00', -240, 1331449200000],
    ['2012-03-11 02:59:59', '2012-03-11T03:59:59-04:00', -240, 1331452799000],
    ['2012-03-11 03:00:00', '2012-03-11T03:00:00-04:00', -240, 1331449200000],
    ['2012-11-04 00:59:59', '2012-11-04T00:59:59-04:00', -240, 1352005199000],
    ['2012-11-04 01:00:00', '2012-11-04T01:00:00-04:00', -240, 1352005200000],
    ['2012-11-04 01:59:59', '2012-11-04T01:59:59-04:00', -240, 1352008799000],
    ['2012-11-04 02:00:00', '2012-11-04T02:00:00-05:00', -300, 1352012400000]
  ];
  cases.forEach(([s, formatted, offset, value]) => {
    const d = dayjs.tz(s, NY);
    assert.equal(d.format(), formatted, s);
    assert.equal(d.utcOffset(), offset, s);
    if (value !== undefined) {
      assert.equal(d.valueOf(), value, s);
    }
  });

  // test/plugin/utc-utcOffset.test.js: change hours in UTC mode
  const u = dayjs.utc('2000-01-01T06:31:00Z');
  assert.equal(u.hour(), 6);
  assert.equal(u.utcOffset(0).hour(), 6);
  assert.equal(u.utcOffset(-60).hour(), 5);
  assert.equal(u.utcOffset(60).hour(), 7);
  assert.equal(u.utcOffset(-30).format('HH:mm'), '06:01');
  assert.equal(u.utcOffset(30).format('HH:mm'), '07:01');

  // test/plugin/utc-utcOffset.test.js: keep hours when adding month in offset mode
  const d10 = dayjs('2000-01-30T06:31:00+10:00').utcOffset(10);
  const dm8 = dayjs('2000-01-30T06:31:00-08:00').utcOffset(-8);
  assert.equal(d10.add(1, 'month').hour(), 6);
  assert.equal(dm8.add(1, 'month').hour(), 6);

  // test/plugin/badMutable.test.js: week() must not change the instance
  // (extended last because badMutable makes later calls mutate globally)
  dayjs.extend(require('dayjs/plugin/badMutable'));
  const w = dayjs('2020-08-28T17:29:59+02:00');
  const format = w.format();
  w.week();
  assert.equal(w.format(), format);
});
