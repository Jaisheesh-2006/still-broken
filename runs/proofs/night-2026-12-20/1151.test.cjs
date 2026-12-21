const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('tz Europe/Berlin formats correctly when locale output has IE11 LTR marks', () => {
  // IE11 (with the Intl timezone polyfill) puts U+200E marks into toLocaleString output.
  const proto = Object.getPrototypeOf(new Date(0));
  const original = proto.toLocaleString;
  proto.toLocaleString = function (...args) {
    return Array.from(original.apply(this, args)).join('\u200E');
  };
  try {
    const result = dayjs('2020-08-04T12:17:00Z').tz('Europe/Berlin').format('YYYY/MM/DD HH:mm');
    assert.equal(result, '2020/08/04 14:17');
  } finally {
    proto.toLocaleString = original;
  }
});
