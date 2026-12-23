const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
require('dayjs/locale/nl');

dayjs.extend(advancedFormat);

test('issue 670: picker date localized with nl shows augustus 28ste', () => {
  // the pickers adapter localizes every date it creates: dayjs(value).locale('nl')
  const july = dayjs(dayjs('2019-07-28')).locale('nl');
  // navigating the calendar (add/set) must keep the Dutch locale
  const august = july.add(1, 'month');

  assert.equal(august.locale(), 'nl');
  assert.equal(august.format('MMMM'), 'augustus');
  assert.equal(august.format('MMMM Do'), 'augustus 28ste');
});
