const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/isSameOrBefore'));
dayjs.extend(require('dayjs/plugin/isSameOrAfter'));

const monthNames = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'
];
const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// A locale whose month names are functions (like the ru, pl or uk locales)
const functionMonthsLocale = {
  name: 'issue-1188-fn-months',
  weekdays: weekdayNames,
  months: (instance) => monthNames[instance.month()],
  monthsShort: (instance) => monthNames[instance.month()]
};

test('dayjs("2019-01-25").format() returns a string instead of throwing a TypeError', () => {
  const value = dayjs('2019-01-25').locale(functionMonthsLocale);
  assert.equal(value.isValid(), true);

  let result;
  let error = null;
  try {
    result = value.format();
  } catch (e) {
    error = e;
  }

  assert.equal(error, null, `format() threw: ${error}`);
  assert.equal(typeof result, 'string');
  assert.equal(result.slice(0, 10), '2019-01-25');
});
