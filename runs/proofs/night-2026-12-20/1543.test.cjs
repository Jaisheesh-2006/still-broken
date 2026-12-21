const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')

test('dayjs(o).isValid() === dayjs(o.values).isValid() === true', () => {
  const o = {values: ['2017-06-17']}
  assert.equal(dayjs(o.values).isValid() === true, true)
  assert.equal(dayjs(o).isValid() === true, true)
})
