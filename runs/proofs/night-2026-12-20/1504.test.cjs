const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/advancedFormat'));

test('dayjs(1360013296, "X") parses a unix timestamp in seconds', () => {
  const d = dayjs(1360013296, 'X');
  assert.equal(d.isValid(), true);
  assert.equal(d.unix(), 1360013296);
});
