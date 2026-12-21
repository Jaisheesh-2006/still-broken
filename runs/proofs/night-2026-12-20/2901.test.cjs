const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('dayjs(\'600\', \'Hmm\') parses as 6:00 AM', () => {
  assert.equal(dayjs('600', 'Hmm').format('h:mm A'), '6:00 AM');
});
