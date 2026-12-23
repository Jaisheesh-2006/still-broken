const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('dayjs("600", "Hmm") parses as 6:00 AM like "0600" with "HHmm"', () => {
  assert.equal(dayjs('0600', 'HHmm').format('h:mm A'), '6:00 AM');
  assert.equal(dayjs('600', 'Hmm').format('h:mm A'), '6:00 AM');
});
