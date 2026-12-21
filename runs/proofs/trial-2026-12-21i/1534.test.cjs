const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('repeating utcOffset(-4) does not shift the formatted time', () => {
  const fmt = 'h:mm A';
  const cases = {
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
  Object.keys(cases).forEach((name) => {
    assert.equal(cases[name], '12:00 PM', name);
  });
});
