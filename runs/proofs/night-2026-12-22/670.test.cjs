const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
require('dayjs/locale/nl');

dayjs.extend(advancedFormat);

test('issue 670: picker adapter with locale nl shows augustus 28ste', () => {
  // what @date-io/dayjs does for <MuiPickersUtilsProvider locale="nl">:
  // every date is created by dayjs(...).locale(locale)
  const withLocale = (locale) => (...args) => dayjs(...args).locale(locale);
  const utilsDayjs = withLocale('nl');

  // the value the picker holds, created from a JS Date as the picker does
  const value = utilsDayjs(new Date(2019, 7, 28));

  // the calendar modal shows the translated month name
  assert.equal(value.format('MMMM'), 'augustus');

  // the textfield shows the date with the Dutch month and ordinal
  assert.equal(value.format('MMMM Do'), 'augustus 28ste');
});
