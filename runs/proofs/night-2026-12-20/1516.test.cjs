const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')
dayjs.extend(require('dayjs/plugin/duration'))

test('Duration toISOString keeps signs of mixed positive and negative units', () => {
  assert.equal(dayjs.duration('P6M3D').toISOString(), 'P6M3D')
  assert.equal(dayjs.duration('-P6M3D').toISOString(), '-P6M3D')
  assert.ok(['-P6M-3D', 'P-6M3D'].includes(dayjs.duration('P-6M3D').toISOString()))
  assert.equal(dayjs.duration('P6M-3D').toISOString(), 'P6M-3D')

  assert.equal(dayjs.duration({ months: 6, days: 3 }).toISOString(), 'P6M3D')
  assert.equal(dayjs.duration({ months: -6, days: -3 }).toISOString(), '-P6M3D')
  assert.ok(['-P6M-3D', 'P-6M3D'].includes(dayjs.duration({ months: -6, days: 3 }).toISOString()))
  assert.equal(dayjs.duration({ months: 6, days: -3 }).toISOString(), 'P6M-3D')

  assert.equal(dayjs.duration('P6M4D').toISOString(), 'P6M4D')
  assert.equal(dayjs.duration('-P6M-4D').toISOString(), '-P6M-4D')
  assert.equal(dayjs.duration('P6M-4D').toISOString(), 'P6M-4D')
  assert.equal(dayjs.duration('-P6M4D').toISOString(), '-P6M4D')

  assert.equal(dayjs.duration('PT3H2M').toISOString(), 'PT3H2M')
  assert.equal(dayjs.duration('-PT3H-2M').toISOString(), '-PT3H-2M')
  assert.equal(dayjs.duration('PT3H-2M').toISOString(), 'PT3H-2M')
  assert.equal(dayjs.duration('-PT3H2M').toISOString(), '-PT3H2M')

  assert.equal(dayjs.duration({ months: 6, days: 4 }).toISOString(), 'P6M4D')
  assert.equal(dayjs.duration({ months: -6, days: 4 }).toISOString(), '-P6M-4D')
  assert.equal(dayjs.duration({ months: 6, days: -4 }).toISOString(), 'P6M-4D')
  assert.equal(dayjs.duration({ months: -6, days: -4 }).toISOString(), '-P6M4D')

  assert.equal(dayjs.duration({ hours: 3, minutes: 2 }).toISOString(), 'PT3H2M')
  assert.equal(dayjs.duration({ hours: -3, minutes: 2 }).toISOString(), '-PT3H-2M')
  assert.equal(dayjs.duration({ hours: 3, minutes: -2 }).toISOString(), 'PT3H-2M')
  assert.equal(dayjs.duration({ hours: -3, minutes: -2 }).toISOString(), '-PT3H2M')
})
