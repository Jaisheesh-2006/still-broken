const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('isSame by date stays true after converting to America/Phoenix', () => {
  const date = dayjs('2020-11-23T12:00:00-06:00', 'YYYY-MM-DDTHH:mm:ssZ');
  const equivalentDate = dayjs('2020-11-23', 'YYYY-MM-DD', true);
  const goodResult = date.isSame(equivalentDate, 'date');

  const desiredTz = 'America/Phoenix';
  const transformedTzDate = dayjs.tz(date, desiredTz);

  const badResult = transformedTzDate.isSame(equivalentDate, 'date');

  assert.equal(goodResult, true);
  assert.equal(transformedTzDate.format('YYYY-MM-DD'), '2020-11-23');
  assert.equal(badResult, true);
});
