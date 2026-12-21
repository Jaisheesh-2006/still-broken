const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

// Issue example: set('date', 30) must give day 30 for fixed dates, as moment does.
test('Set Day to 30 on fixed dates', () => {
  const starts = [
    '2018-01-01T00:00:00.000Z',
    '2018-01-15T12:30:45.000Z',
    '2018-03-31T23:59:59.000Z',
    '2018-05-31T00:00:00.000Z',
    '2018-12-10T08:00:00.000Z'
  ];
  for (const start of starts) {
    const result = dayjs(start).set('date', 30);
    assert.equal(result.date(), 30, start);
  }
});
