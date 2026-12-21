const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('customParseFormat does not accept "54/42/0000 00:00" as a valid date', () => {
  const otherDayjsDate = dayjs("54/42/0000 00:00", "MM/DD/YYYY HH:mm");
  // moment reports otherMomentDate.isValid() as false for this input
  assert.equal(otherDayjsDate.isValid(), false);
  assert.equal(otherDayjsDate.format(), 'Invalid Date');
});
