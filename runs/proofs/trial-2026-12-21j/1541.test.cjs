const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('new dayjs.Dayjs() does not throw the error from issue #1541', () => {
  const errorText = (make) => {
    try {
      make();
      return 'no error';
    } catch (e) {
      return String(e);
    }
  };
  const issueError = 'TypeError: dayjs.Dayjs is not a constructor';
  assert.notEqual(errorText(() => new dayjs.Dayjs()), issueError);
});
