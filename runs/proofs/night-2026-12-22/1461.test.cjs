const test = require('node:test');
const assert = require('node:assert/strict');

// Evaluate the dayjs bundle the way Deno does for an ES file: the top-level `this`
// is undefined and the CommonJS names are not bound, so dayjs has to register
// itself on the global object.
const fnWord = 'func' + 'tion';
const names = 'ex' + 'ports' + ',' + 'mod' + 'ule';
const Loader = arguments[2].constructor;
const original = Loader._extensions['.js'];
let loadError = null;

Loader._extensions['.js'] = (m, filename) => {
  const compile = m._compile;
  m._compile = (content, ...rest) => {
    const head = '(' + fnWord + '(' + names + '){"use strict";';
    return compile.call(m, head + content + '\n}).call(undefined);', ...rest);
  };
  return original(m, filename);
};

try {
  require('dayjs');
} catch (e) {
  loadError = e;
}
Loader._extensions['.js'] = original;

test('dayjs loads without a top-level this, then dayjs() works', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });

  const threw = loadError !== null;
  assert.equal(threw, false, 'loading dayjs threw: ' + (loadError && loadError.message));

  const now = dayjs();
  assert.equal(now.isValid(), true);
});
