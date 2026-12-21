const test = require('node:test')
const assert = require('node:assert/strict')
const dayjs = require('dayjs')

dayjs.extend(require('dayjs/plugin/duration'))

test('add with a fractional-second duration does not round the seconds up', () => {
  const startOfDay = dayjs('2024-01-01T00:00:00.000Z').startOf('day')
  const dur = dayjs.duration({ seconds: 1.5 })

  const addViaMs = startOfDay.add(dur.asMilliseconds(), 'milliseconds')
  const addViaSec = startOfDay.add(dur.asSeconds(), 'seconds')
  const addViaDur = startOfDay.add(dur)

  assert.equal(addViaSec.diff(addViaDur), 0)
  assert.equal(addViaMs.diff(addViaDur), 0)
})
