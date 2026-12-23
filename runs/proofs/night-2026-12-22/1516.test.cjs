const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const duration = require('dayjs/plugin/duration');

dayjs.extend(duration);

test('Duration toISOString keeps mixed positive and negative units', () => {
  const fromString = [
    ['P6M4D', 'P6M4D'],
    ['-P6M-4D', '-P6M-4D'],
    ['P6M-4D', 'P6M-4D'],
    ['-P6M4D', '-P6M4D'],
    ['PT3H2M', 'PT3H2M'],
    ['-PT3H-2M', '-PT3H-2M'],
    ['PT3H-2M', 'PT3H-2M'],
    ['-PT3H2M', '-PT3H2M'],
    ['-P6M3D', '-P6M3D']
  ]
  fromString.forEach(([input, expected]) => {
    assert.equal(dayjs.duration(input).toISOString(), expected, `string ${input}`)
  })

  const fromObject = [
    [{ months: 6, days: 4 }, 'P6M4D'],
    [{ months: -6, days: 4 }, '-P6M-4D'],
    [{ months: 6, days: -4 }, 'P6M-4D'],
    [{ months: -6, days: -4 }, '-P6M4D'],
    [{ hours: 3, minutes: 2 }, 'PT3H2M'],
    [{ hours: -3, minutes: 2 }, '-PT3H-2M'],
    [{ hours: 3, minutes: -2 }, 'PT3H-2M'],
    [{ hours: -3, minutes: -2 }, '-PT3H2M']
  ]
  fromObject.forEach(([input, expected]) => {
    assert.equal(dayjs.duration(input).toISOString(), expected, JSON.stringify(input))
  })
})
