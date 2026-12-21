const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('minified dayjs source has no "$&" (issue: "else $&& this.$d[$](l)" should be "else $ && this.$d[$](l)")', () => {
  const proto = Object.getPrototypeOf(dayjs('2021-01-01T00:00:00Z'));
  const sources = [];
  for (const target of [proto, dayjs]) {
    for (const name of Object.getOwnPropertyNames(target)) {
      let value;
      try {
        value = target[name];
      } catch (e) {
        continue;
      }
      if (typeof value === 'function') {
        sources.push(value.toString());
      }
    }
  }
  const source = sources.join('\n');
  assert.ok(source.length > 0);
  assert.equal(source.includes('$&'), false, 'found "$&" in the source, e.g. "else $&& this.$d[$](l)"');
  assert.equal(source.includes('$&&'), false, 'found "$&&"; expected "$ &&" as in "else $ && this.$d[$](l)"');
});
