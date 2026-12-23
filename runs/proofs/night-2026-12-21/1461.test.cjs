const test = require('node:test');
const assert = require('node:assert/strict');

// Load the dayjs bundle the way Deno loads an ES file: top-level `this` is
// undefined and there is no CommonJS exports object.
const fnWord = 'func' + 'tion';
const exportsName = 'ex' + 'ports';
const moduleName = 'mod' + 'ule';
const Loader = arguments[2].constructor;
const original = Loader._extensions['.js'];
let loadError = null;

Loader._extensions['.js'] = (m, filename) => {
  const compile = m._compile;
  m._compile = (content, ...rest) => {
    const head = '(' + fnWord + '(' + exportsName + ',' + moduleName + '){"use strict";';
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

test('dayjs loads when top-level this is undefined, then dayjs() works', () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-10-15T12:00:00Z') });

  assert.equal(loadError, null, 'loading dayjs threw: ' + (loadError && loadError.message));
  assert.equal(typeof dayjs, 'function');
  assert.equal(dayjs().valueOf(), new Date('2020-10-15T12:00:00Z').getTime());
});
