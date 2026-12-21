const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

dayjs.locale('ko', {
  name: 'ko',
  meridiem: (hour) => (hour < 12 ? '오전' : '오후')
});

test('parsing 오후 in a string creates a time in the afternoon', () => {
  const input = '2019/9/2 오후 3:30:00';
  const fmt = 'YYYY/M/D A h:mm:ss';
  const d = dayjs(input, fmt, 'ko', true);
  assert.equal(d.isValid(), true);
  assert.equal(d.locale('ko').format('A'), '오후');
  assert.equal(d.locale('ko').format(fmt), input);
});
