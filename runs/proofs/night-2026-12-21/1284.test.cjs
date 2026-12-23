const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/relativeTime'));
dayjs.extend(require('dayjs/plugin/localizedFormat'));
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('absolute format of a dayjs.utc date is as current-timezone aware as fromNow', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-20T23:46:00Z') });

  const date = dayjs.utc('2020-12-20T23:30:00.000');
  // relative formatting already respects the current timezone (issue: "16 minutes ago")
  assert.equal(date.fromNow(), '16 minutes ago');

  // the same instant, parsed as an ordinary current-timezone dayjs object
  const local = dayjs(new Date('2020-12-20T23:30:00.000Z'));

  // absolute formatting must give the same current-timezone result
  assert.equal(date.format(), local.format());
  assert.equal(date.format('LLL'), local.format('LLL'));
});
