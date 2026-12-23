const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')

test('dayjs(o) with a values array is valid, like dayjs(o.values)', () => {
  const o = { values: ['2017-06-17'] }
  assert.equal(dayjs(o).isValid(), true)
  assert.equal(dayjs(o).isValid(), dayjs(o.values).isValid())
})
