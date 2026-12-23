const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
const isoWeeksInYear = require('dayjs/plugin/isoWeeksInYear');
const customParseFormat = require('dayjs/plugin/customParseFormat');
const weekYear = require('dayjs/plugin/weekYear');
const weekOfYear = require('dayjs/plugin/weekOfYear');
const isoWeek = require('dayjs/plugin/isoWeek');

dayjs.extend(advancedFormat);
dayjs.extend(customParseFormat);
dayjs.extend(weekYear);
dayjs.extend(weekOfYear);
dayjs.extend(isoWeek);
dayjs.extend(isoWeeksInYear);

test('dayjs("2020-12", "YYYY-ww", true).format("YYYY-ww") round-trips', () => {
  const parsed = dayjs('2020-12', 'YYYY-ww', true);
  assert.equal(parsed.format('YYYY-ww') === '2020-12', true);
  assert.equal(parsed.format('YYYY-ww'), '2020-12');
});
