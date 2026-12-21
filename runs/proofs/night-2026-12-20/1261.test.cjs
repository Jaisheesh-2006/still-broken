const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));
dayjs.extend(require('dayjs/plugin/utc'));
dayjs.extend(require('dayjs/plugin/objectSupport'));

test("dayjs('18:40:44', 'HH:mm:ss') parses a time string without year, month and day", () => {
  const variants = [
    dayjs('18:40:44', 'HH:mm:ss'),
    dayjs('18:40:44', 'HH:mm:ss', 'en'),
    dayjs('18:40:44', 'HH:mm:ss', true),
    dayjs.utc('18:40:44', 'HH:mm:ss'),
  ];
  variants.forEach((d) => {
    assert.equal(d.isValid(), true);
    assert.equal(d.$H, 18);
    assert.equal(d.$m, 40);
    assert.equal(d.$s, 44);
    assert.equal(d.$ms, 0);
    assert.equal(d.format('HH:mm:ss'), '18:40:44');
  });
});
