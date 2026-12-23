const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');

dayjs.extend(utc);

test('dayjs.utc parses fractional seconds without Z as fractions of a second', () => {
  const a = dayjs.utc('2022-10-01T11:34:02.02');
  assert.equal(a.format('SSS'), '020');
  assert.equal(a.toISOString(), '2022-10-01T11:34:02.020Z');

  const b = dayjs.utc('2022-10-01T11:34:02.2');
  assert.equal(b.format('SSS'), '200');
  assert.equal(b.toISOString(), '2022-10-01T11:34:02.200Z');

  const c = dayjs.utc('2022-10-01T11:34:02.020');
  assert.equal(c.format('SSS'), '020');
  assert.equal(c.toISOString(), '2022-10-01T11:34:02.020Z');

  const d = dayjs.utc('2022-10-01T11:34:02.02Z');
  assert.equal(d.format('SSS'), '020');
  assert.equal(d.toISOString(), '2022-10-01T11:34:02.020Z');
});
