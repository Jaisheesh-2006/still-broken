const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/timezone'));

test('startOf("day").unix() in Europe/Budapest is not 1:00:00 on 17 March 2021', () => {
  const date = dayjs(1615997700000).tz('Europe/Budapest');
  const pattern = 'dddd, D MMMM YYYY H:mm:ss';

  assert.equal(date.format(pattern), 'Wednesday, 17 March 2021 17:15:00');

  const startOfDay = date.startOf('day').unix();
  const shown = dayjs((startOfDay * 1000)).tz('Europe/Budapest').format(pattern);

  assert.notEqual(shown, 'Wednesday, 17 March 2021 1:00:00');
});
