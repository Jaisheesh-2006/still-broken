const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('dayjs.utc parses fractional seconds without Z as fractions of a second', () => {
  let d = dayjs.utc('2022-10-01T11:34:02.02');
  assert.equal(d.format('SSS'), '020');
  assert.equal(d.toISOString(), '2022-10-01T11:34:02.020Z');

  d = dayjs.utc('2022-10-01T11:34:02.2');
  assert.equal(d.format('SSS'), '200');
  assert.equal(d.toISOString(), '2022-10-01T11:34:02.200Z');

  d = dayjs.utc('2022-10-01T11:34:02.020');
  assert.equal(d.format('SSS'), '020');
  assert.equal(d.toISOString(), '2022-10-01T11:34:02.020Z');

  d = dayjs.utc('2022-10-01T11:34:02.02Z');
  assert.equal(d.format('SSS'), '020');
  assert.equal(d.toISOString(), '2022-10-01T11:34:02.020Z');
});
