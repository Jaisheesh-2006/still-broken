const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('issue 1258: instance locale with weekStart does not break format globally', () => {
  const d = () => dayjs('2020-12-07T10:00:00');

  assert.equal(d().format('DD MM YYYY'), '07 12 2020');

  assert.doesNotThrow(() => d().locale('en', { weekStart: 1 }).valueOf());

  let out;
  assert.doesNotThrow(() => {
    out = d().format('DD MM YYYY');
  });
  assert.equal(out, '07 12 2020');
});
