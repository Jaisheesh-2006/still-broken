const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('issue 878: utc().add(1, hour) compares and truncates like the same instant', () => {
  const formatter = 'YYYY-MM-DD HH:mm:ss';
  const local = dayjs('2020-04-23T15:00:00');
  const other = dayjs('2020-04-23T09:00:00');
  const otherUtc = dayjs.utc('2020-04-23T09:00:00');
  const hourMs = 3600000;
  const nextMs = local.valueOf() + hourMs;
  const viaUtc = local.utc().add(1, 'hour');
  const plain = local.add(1, 'hour');
  const nextIso = dayjs(nextMs).toISOString();

  assert.equal(viaUtc.valueOf(), nextMs);
  assert.equal(viaUtc.format(formatter), nextIso.slice(0, 19).replace('T', ' '));
  assert.equal(viaUtc.isAfter(other), plain.isAfter(other));
  assert.equal(viaUtc.isAfter(otherUtc), nextMs > otherUtc.valueOf());
  assert.equal(viaUtc.isBefore(otherUtc), nextMs < otherUtc.valueOf());
  assert.equal(otherUtc.isAfter(viaUtc), otherUtc.valueOf() > nextMs);
  assert.equal(viaUtc.isAfter(other, 'hour'), plain.isAfter(other, 'hour'));
  assert.equal(viaUtc.isAfter(otherUtc, 'minute'), nextMs > otherUtc.valueOf());
  assert.equal(viaUtc.isSame(otherUtc, 'hour'), (nextMs === otherUtc.valueOf()));
  assert.equal(viaUtc.isSame(plain), true);
  assert.equal(viaUtc.isSame(plain, 'day'), true);
  const gapMs = nextMs - otherUtc.valueOf();
  const dayMs = 24 * hourMs;
  const dayStart = nextMs - (nextMs % dayMs);
  assert.equal(viaUtc.diff(otherUtc, 'hour'), Math.trunc(gapMs / hourMs));
  assert.equal(viaUtc.startOf('hour').valueOf(), nextMs);
  assert.equal(viaUtc.startOf('day').valueOf(), dayStart);
  assert.equal(viaUtc.endOf('day').valueOf(), (dayStart + dayMs) - 1);
});
