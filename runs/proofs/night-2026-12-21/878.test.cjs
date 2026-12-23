const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));

test('issue 878: utc results compare the same as without utc', () => {
  const formatter = 'YYYY-MM-DD HH:mm:ss';
  const local = dayjs('2020-04-23T15:00:00');
  const other = dayjs('2020-04-23T09:00:00');
  const utcOne = local.utc();
  const viaUtc = utcOne.add(1, 'hour');

  assert.equal(utcOne.valueOf(), local.valueOf());
  assert.equal(utcOne.format(formatter), local.toISOString().slice(0, 19).replace('T', ' '));
  assert.equal(viaUtc.valueOf() - local.valueOf(), 3600000);
  assert.equal(viaUtc.diff(local, 'hour'), 1);
  assert.equal(viaUtc.isAfter(local), true);
  assert.equal(local.isBefore(viaUtc), true);
  assert.equal(viaUtc.isSame(local.add(1, 'hour')), true);
  assert.equal(viaUtc.isAfter(other.utc()), local.add(1, 'hour').isAfter(other));
  assert.equal(viaUtc.isAfter(other, 'hour'), local.add(1, 'hour').isAfter(other, 'hour'));
  assert.equal(other.isAfter(viaUtc), local.add(1, 'hour').isBefore(other));
});
