const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('dayjs(null) works for every overload listed in the issue', () => {
  const overloads = [
    () => dayjs(null),
    () => dayjs(null, 'YYYY-MM-DD', true),
    () => dayjs(null, 'YYYY-MM-DD', 'en', true)
  ];
  const results = overloads.map((call) => call());
  results.forEach((result) => {
    assert.equal(dayjs.isDayjs(result), true);
    assert.doesNotThrow(() => result.format());
    assert.doesNotThrow(() => result.toDate());
  });
});
