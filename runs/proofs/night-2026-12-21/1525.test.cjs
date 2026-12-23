const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('strict parse of "May 17, 2021 <time>pm" with H:mma is valid for 12:00pm and 1:00pm', () => {
  const inputs = ['May 17, 2021 12:00pm', 'May 17, 2021 1:00pm'];
  const results = inputs.map((input) => dayjs(input, 'MMMM D, YYYY H:mma', true).isValid());
  assert.deepEqual(results, [true, true]);
});
