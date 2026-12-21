const test = require('node:test');
const assert = require('node:assert/strict');

test('dayjs bundle loads when top-level this is undefined (Deno ES module)', () => {
  const fn = 'func' + 'tion';
  const exportsName = 'ex' + 'ports';
  const moduleName = 'mod' + 'ule';
  const original = require.extensions['.js'];

  // Re-run the dayjs bundle the way an ES module loader does: `this` is undefined
  // and there is no CommonJS exports/module object.
  require.extensions['.js'] = (m, filename) => {
    const compile = m._compile;
    m._compile = (content, ...rest) =>
      compile.call(
        m,
        '(' + fn + '(' + exportsName + ',' + moduleName + '){"use strict";' + content + '\n}).call(undefined);',
        ...rest
      );
    return original(m, filename);
  };

  let error = null;
  try {
    require('dayjs');
  } catch (e) {
    error = e;
  } finally {
    require.extensions['.js'] = original;
  }

  assert.equal(error, null, 'loading dayjs threw: ' + (error && error.message));
  assert.equal(typeof dayjs, 'function');
});
