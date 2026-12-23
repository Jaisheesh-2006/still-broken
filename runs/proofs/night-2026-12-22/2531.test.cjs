const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('add with a fractional-second duration matches adding the same ms or seconds', () => {
  const startOfDay = dayjs('2020-10-15T00:00:00Z').startOf('day');
  const dur = dayjs.duration({ seconds: 1.5 });

  const addViaMs = startOfDay.add(dur.asMilliseconds(), 'milliseconds');
  const addViaSec = startOfDay.add(dur.asSeconds(), 'seconds');
  const addViaDur = startOfDay.add(dur);

  assert.equal(addViaSec.diff(addViaDur), 0);
  assert.equal(addViaMs.diff(addViaDur), 0);
});
