const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs.extend accepts a plugin written as `export default` and foo() returns foo', () => {
  // require() of an ES module with `export default (option, dayjsClass, dayjsFactory) => {...}`
  const foo = {
    __esModule: true,
    default: (option, dayjsClass, dayjsFactory) => {
      dayjsClass.prototype.foo = function () { return 'foo'; };
    }
  };
  let result;
  try {
    dayjs.extend(foo);
    result = dayjs('2021-01-01').foo();
  } catch (e) {
    result = e.message;
  }
  assert.equal(result, 'foo');
});
