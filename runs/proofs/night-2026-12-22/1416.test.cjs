const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('duration parses its own ISO8601 output without scientific notation', () => {
  const iso = dayjs.duration(6120000.000000001).toISOString();
  assert.equal(/e/i.test(iso), false);
  const parsed = dayjs.duration(iso);
  assert.equal(Math.round(parsed.asMilliseconds()), 6120000);
  assert.equal(parsed.toISOString(), iso);
});
