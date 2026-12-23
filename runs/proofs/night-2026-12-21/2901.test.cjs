const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('Hmm parses a three digit time like 600 as 6:00 AM', () => {
  assert.equal(dayjs('600', 'Hmm').format('h:mm A'), '6:00 AM');
  assert.equal(dayjs('0600', 'HHmm').format('h:mm A'), '6:00 AM');
});
