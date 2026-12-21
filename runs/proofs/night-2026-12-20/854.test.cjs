const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/relativeTime'));

test('relative date does not throw for ar-ly, de-ch, it-ch, lv, mr and sl', () => {
  const names = ['ar-ly', 'de-ch', 'it-ch', 'lv', 'mr', 'sl'];
  const failures = [];
  names.forEach((name) => {
    // locale without its own relativeTime block, as those locales lacked one
    dayjs.locale({
      name,
      weekdays: 'Sunday_Monday_Tuesday_Wednesday_Thursday_Friday_Saturday'.split('_'),
      months: 'January_February_March_April_May_June_July_August_September_October_November_December'.split('_')
    }, null, true);
  });
  const base = dayjs('2020-03-10T12:00:00Z');
  names.forEach((name) => {
    try {
      const out = base.locale(name).add(3, 'day').from(base);
      assert.equal(typeof out, 'string');
    } catch (e) {
      failures.push(`${name}: ${e && e.message}`);
    }
  });
  assert.deepEqual(failures, []);
});
