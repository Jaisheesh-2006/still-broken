const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/duration'));

test('duration can parse its own toISOString output (issue 1416)', () => {
  const iso = dayjs.duration(6120000.000000001).toISOString();
  assert.ok(!/e/i.test(iso), `no scientific notation in ISO string, got ${iso}`);

  const parsed = dayjs.duration(iso);
  assert.notEqual(parsed.toISOString(), 'P0D');
  assert.equal(parsed.toISOString(), iso);
  assert.ok(Math.abs(parsed.asMilliseconds() - 6120000) < 1);
});
