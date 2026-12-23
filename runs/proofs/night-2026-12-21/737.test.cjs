const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('customParseFormat marks out-of-range dates from the issue as invalid', () => {
  const dayjsDate = dayjs('00/00/0000 00:00', 'MM/DD/YYYY HH:mm');
  const otherDayjsDate = dayjs('54/42/0000 00:00', 'MM/DD/YYYY HH:mm');

  assert.equal(dayjsDate.isValid(), false);
  assert.equal(otherDayjsDate.isValid(), false);
});
