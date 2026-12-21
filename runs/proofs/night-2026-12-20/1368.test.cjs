const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test('non strict parsing with customParseFormat returns Nov 1st 2019 for all cases', () => {
  const cases = [
    ['201911', 'YYYY-M'],
    ['201911', 'YYYYM'],
    ['2019-11', 'YYYY-M'],
    ['2019-11', 'YYYYM']
  ];
  const results = cases.map(([input, format]) => {
    const d = dayjs(input, format, false);
    return [d.year(), d.month(), d.date()];
  });
  assert.deepEqual(results, cases.map(() => [2019, 10, 1]));
});
