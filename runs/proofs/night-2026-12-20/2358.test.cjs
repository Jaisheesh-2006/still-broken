const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/advancedFormat'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/weekYear'));
dayjs.extend(require('dayjs/plugin/weekOfYear'));
dayjs.extend(require('dayjs/plugin/isoWeek'));
dayjs.extend(require('dayjs/plugin/isoWeeksInYear'));

test("dayjs('2020-12', 'YYYY-ww').format('YYYY-ww') equals '2020-12'", () => {
  assert.equal(dayjs('2020-12', 'YYYY-ww', true).format('YYYY-ww') === '2020-12', true);
  assert.equal(dayjs('2020-12', 'YYYY-ww').format('YYYY-ww'), '2020-12');
});
