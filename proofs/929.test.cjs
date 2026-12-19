// Proof for iamkun/dayjs#929: customParseFormat strict mode rejects a valid date whose offset differs from local time.
// run_repro sets process.env.TZ (Europe/London, the reporter's zone) inside node before this file loads.
// No "now" is used: the input date is fixed, taken from the issue.
const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));

test('#929 strict parse of "2018-04-01 00:01:00 +0000" keeps that instant', () => {
  const parsed = dayjs('2018-04-01 00:01:00 +0000', 'YYYY-MM-DD HH:mm:ss ZZ', true);
  assert.equal(parsed.utc().format('YYYY-MM-DD HH:mm:ss ZZ'), '2018-04-01 00:01:00 +0000');
});
