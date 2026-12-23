const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/devHelper'));

test('dayjs(undefined).isValid() warns about undefined via devHelper', () => {
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => {
    warnings.push(args.join(' '));
  };
  try {
    dayjs(undefined).isValid();
  } finally {
    console.warn = originalWarn;
  }
  const mentionsUndefined = warnings.some((message) => message.includes('undefined'));
  assert.ok(mentionsUndefined, 'expected a devHelper warning mentioning undefined');
});
