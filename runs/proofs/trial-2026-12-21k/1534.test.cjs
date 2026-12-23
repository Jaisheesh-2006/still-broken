const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('repeated utcOffset(-4) keeps the formatted time at 12:00 PM', () => {
  const fmt = 'h:mm A';
  const march13 = '2021-03-13T16:00:00.000Z';
  const march14 = '2021-03-14T16:00:00.000Z';

  assert.equal(dayjs(march13).utcOffset(-4).format(fmt), '12:00 PM');
  assert.equal(dayjs(march13).utcOffset(-4).utcOffset(-4).format(fmt), '12:00 PM');
  assert.equal(
    dayjs(march13).utcOffset(-4).utcOffset(0).utcOffset(-4).format(fmt),
    '12:00 PM'
  );

  assert.equal(dayjs(march14).utcOffset(-4).format(fmt), '12:00 PM');
  assert.equal(dayjs(march14).utcOffset(-4).utcOffset(-4).format(fmt), '12:00 PM');
  assert.equal(
    dayjs(march14).utcOffset(-4).utcOffset(0).utcOffset(-4).format(fmt),
    '12:00 PM'
  );
});
