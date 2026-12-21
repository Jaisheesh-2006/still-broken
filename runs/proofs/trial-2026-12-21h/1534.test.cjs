const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('repeated utcOffset(-4) keeps the formatted time at 12:00 PM', () => {
  const fmt = 'h:mm A';
  const result = {
    '13th 1xUTC offset': dayjs('2021-03-13T16:00:00.000Z').utcOffset(-4).format(fmt),
    '13th 2xUTC offset': dayjs('2021-03-13T16:00:00.000Z')
      .utcOffset(-4)
      .utcOffset(-4)
      .format(fmt),
    '13th Change UTC offset': dayjs('2021-03-13T16:00:00.000Z')
      .utcOffset(-4)
      .utcOffset(0)
      .utcOffset(-4)
      .format(fmt),
    '14th 1xUTC offset': dayjs('2021-03-14T16:00:00.000Z').utcOffset(-4).format(fmt),
    '14th 2xUTC offset': dayjs('2021-03-14T16:00:00.000Z')
      .utcOffset(-4)
      .utcOffset(-4)
      .format(fmt),
    '14th Change UTC offset': dayjs('2021-03-14T16:00:00.000Z')
      .utcOffset(-4)
      .utcOffset(0)
      .utcOffset(-4)
      .format(fmt)
  };
  assert.deepEqual(result, {
    '13th 1xUTC offset': '12:00 PM',
    '13th 2xUTC offset': '12:00 PM',
    '13th Change UTC offset': '12:00 PM',
    '14th 1xUTC offset': '12:00 PM',
    '14th 2xUTC offset': '12:00 PM',
    '14th Change UTC offset': '12:00 PM'
  });
});
