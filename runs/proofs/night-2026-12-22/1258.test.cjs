const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('changing weekStart on an instance locale does not break format', () => {
  const base = '2020-12-07T12:00:00';
  assert.equal(dayjs(base).format('DD MM YYYY'), '07 12 2020');

  dayjs(base).locale('en', { weekStart: 1 }).valueOf();

  assert.doesNotThrow(() => dayjs(base).format('DD MM YYYY'));
  assert.equal(dayjs(base).format('DD MM YYYY'), '07 12 2020');
});
