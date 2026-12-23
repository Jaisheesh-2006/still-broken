const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');
require('dayjs/locale/ko');

dayjs.extend(customParseFormat);

test('parsing 오후 with A in strict ko mode gives an afternoon hour', () => {
  const meridiem = (hour) => (hour < 12 ? '오전' : '오후');
  const d = dayjs('2019/9/2 오후 3:30:00', 'YYYY/M/D A h:mm:ss', 'ko', true);
  assert.equal(d.isValid(), true);
  assert.equal(meridiem(d.hour()), '오후');
  assert.equal(d.hour() >= 12, true);
});
