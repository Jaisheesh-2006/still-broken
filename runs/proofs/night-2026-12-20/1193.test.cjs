const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('dayjs.tz with a custom format uses the default timezone', () => {
  dayjs.tz.setDefault('Europe/Berlin');

  let value;
  try {
    value = dayjs.tz('02.04.1971', 'DD.MM.YYYY').unix();
  } catch (e) {
    value = String(e);
  }

  assert.equal(value, 39394800);
});
