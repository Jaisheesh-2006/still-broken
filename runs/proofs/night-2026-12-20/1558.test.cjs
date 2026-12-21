const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));
dayjs.extend(require('dayjs/plugin/localizedFormat'));
dayjs.extend(require('dayjs/plugin/advancedFormat'));

function run(fmt) {
  try {
    return dayjs(null).format(fmt);
  } catch (e) {
    return 'threw ' + String(e && e.name) + ': ' + String(e && e.message);
  }
}

test('format on dayjs(null) returns "Invalid Date" instead of throwing', () => {
  assert.equal(run('lll'), 'Invalid Date');
  assert.equal(run('lll z'), 'Invalid Date');
});
