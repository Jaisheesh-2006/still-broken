const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const advancedFormat = require('dayjs/plugin/advancedFormat');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(advancedFormat);
dayjs.extend(customParseFormat);

test('dayjs(1360013296, "X") parses the number as unix seconds', () => {
  const d = dayjs(1360013296, 'X');
  assert.equal(d.isValid(), true);
  assert.equal(d.unix(), 1360013296);
  assert.equal(d.toISOString(), '2013-02-04T21:28:16.000Z');
});
