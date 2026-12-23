const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('dayjs.extend accepts a plugin module with a default export and foo() returns foo', () => {
  const foo = {
    default: (option, dayjsClass) => {
      dayjsClass.prototype.foo = () => 'foo';
    }
  };
  let result;
  try {
    dayjs.extend(foo);
    result = dayjs(0).foo();
  } catch (e) {
    result = e.message;
  }
  assert.equal(result, 'foo');
});
