const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

test('minified dayjs is safe in String.replace: no "$&" such as "else $&& this.$d[$](l)"', () => {
  const proto = Object.getPrototypeOf(dayjs('2021-01-01T00:00:00Z'));
  const sources = [dayjs.toString()];
  [proto, dayjs].forEach((target) => {
    Object.getOwnPropertyNames(target).forEach((name) => {
      const desc = Object.getOwnPropertyDescriptor(target, name);
      if (desc && (typeof desc.value === 'function')) {
        sources.push(desc.value.toString());
      }
    });
  });
  const source = sources.join('\n');
  assert.ok(source.length > 0);

  // A framework that inlines the module with String.replace gets "$&" expanded to the match.
  const inlined = '@@MATCH@@'.replace('@@MATCH@@', source);
  assert.equal(inlined.includes('@@MATCH@@'), false, 'source was altered by "$&" expansion');
  assert.equal(inlined, source);

  // The issue's snippet is "else $&& this.$d[$](l)"; the sequence "$&&" must not appear.
  assert.equal(source.includes('$&&'), false, 'found "$&&" in the source');
});
