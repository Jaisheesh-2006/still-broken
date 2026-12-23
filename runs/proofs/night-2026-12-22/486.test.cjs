const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs handles every input listed in the issue like the Date constructor', () => {
  const inputs = [
    {},
    function () {},
    Infinity,
    12345,
    'Mon Jan 01 2018 00:00:00 GMT+0100 (Mitteleuropäische Normalzeit)',
    () => '2018-01-01',
    [2018, 1, 1],
    null
  ];
  inputs.forEach((input) => {
    const expected = new Date(input);
    assert.equal(dayjs(input).isValid(), !Number.isNaN(expected.valueOf()));
    assert.equal(dayjs(input).valueOf(), expected.valueOf());
  });
  assert.equal(dayjs(null).valueOf(), new Date(0).valueOf());
});
