const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('changing weekStart through locale() does not break format()', () => {
  const fmt = 'DD MM YYYY';
  assert.equal(dayjs('2020-12-07T10:00:00').format(fmt), '07 12 2020');

  const local = dayjs('2020-12-07T10:00:00').locale('en', { weekStart: 1 });
  assert.equal(typeof local.valueOf(), 'number');

  assert.doesNotThrow(() => dayjs('2020-12-07T10:00:00').format(fmt));
  assert.equal(dayjs('2020-12-07T10:00:00').format(fmt), '07 12 2020');

  assert.doesNotThrow(() => local.format(fmt));
  assert.equal(local.format(fmt), '07 12 2020');
});
