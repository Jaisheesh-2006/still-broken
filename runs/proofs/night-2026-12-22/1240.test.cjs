const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/devHelper'));

test('dayjs(undefined).isValid() shows a devHelper warning mentioning undefined', (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const valid = dayjs(undefined).isValid();
  const messages = warn.mock.calls.map((call) => call.arguments.join(' '));
  assert.equal(valid, true);
  assert.equal(messages.length > 0, true, 'expected a development warning for undefined');
  assert.equal(
    messages.some((message) => message.toLowerCase().includes('undefined')),
    true
  );
});
