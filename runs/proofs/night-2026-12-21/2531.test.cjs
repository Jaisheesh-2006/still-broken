const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('add with a duration of 1.5 seconds keeps the fractional second', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });

  const startOfDay = dayjs().startOf('day');
  const dur = dayjs.duration({ seconds: 1.5 });

  const addViaMs = startOfDay.add(dur.asMilliseconds(), 'milliseconds');
  const addViaSec = startOfDay.add(dur.asSeconds(), 'seconds');
  const addViaDur = startOfDay.add(dur);

  assert.equal(addViaSec.diff(addViaDur), 0);
  assert.equal(addViaMs.diff(addViaDur), 0);
});
