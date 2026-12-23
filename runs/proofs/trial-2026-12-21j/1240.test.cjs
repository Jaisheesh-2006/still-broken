const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const devHelper = require('dayjs/plugin/devHelper');

dayjs.extend(devHelper);

test('dayjs(undefined).isValid() shows a devHelper warning mentioning undefined', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  dayjs(undefined).isValid();
  const messages = warn.mock.calls.map((call) => call.arguments.join(' '));
  assert.match(messages.join('\n'), /undefined/);
});
