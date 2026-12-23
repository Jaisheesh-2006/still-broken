const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const customParseFormat = require('dayjs/plugin/customParseFormat');

test('dayjs.tz(input, format) uses the default timezone', () => {
  dayjs.extend(utc);
  dayjs.extend(timezone);
  dayjs.extend(customParseFormat);
  dayjs.tz.setDefault('Europe/Berlin');

  assert.equal(dayjs.tz('02.04.1971', 'DD.MM.YYYY', 'Europe/Berlin').unix(), 39394800);

  let result;
  try {
    result = dayjs.tz('02.04.1971', 'DD.MM.YYYY').unix();
  } catch (e) {
    result = e.message;
  }
  assert.equal(result, 39394800);

  assert.equal(dayjs.tz('1971/04/02').unix(), 39394800);
});
