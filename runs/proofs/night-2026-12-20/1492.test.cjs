const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('Is Date Valid? strict parsing of "2021-04-28T00:00:00.000+0000" with "YYYY-MM-DDTHH:mm:ss.SSSZZ" logs true', () => {
  const isValid = dayjs('2021-04-28T00:00:00.000+0000', 'YYYY-MM-DDTHH:mm:ss.SSSZZ', true).isValid();
  assert.equal(isValid, true);
});
