const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

test("time-only strings like dayjs('18:40:44', 'HH:mm:ss') parse on the current date", () => {
  test.mock.timers.enable({ apis: ['Date'], now: new Date('2020-12-08T04:00:00Z') });
  const cases = [
    ['18:40:44', 'HH:mm:ss', '2020-12-08 18:40:44.000'],
    ['18:40', 'HH:mm', '2020-12-08 18:40:00.000'],
    ['6:40:44', 'H:m:s', '2020-12-08 06:40:44.000'],
    ['18:40:44.123', 'HH:mm:ss.SSS', '2020-12-08 18:40:44.123'],
    ['06:40:44 PM', 'hh:mm:ss A', '2020-12-08 18:40:44.000'],
  ];
  cases.forEach((c) => {
    const d = dayjs(c[0], c[1]);
    assert.equal(d.isValid(), true, c[1]);
    assert.equal(d.format('YYYY-MM-DD HH:mm:ss.SSS'), c[2], c[1]);
    assert.equal(d.$D, 8, c[1]);
    assert.equal(d.$M, 11, c[1]);
    assert.equal(d.$y, 2020, c[1]);
  });
  const issue = dayjs('18:40:44', 'HH:mm:ss');
  assert.equal(issue.$H, 18);
  assert.equal(issue.$m, 40);
  assert.equal(issue.$s, 44);
  assert.equal(issue.$ms, 0);
  assert.equal(issue.$W, 2);
});
