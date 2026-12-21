const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');
const customParseFormat = require('dayjs/plugin/customParseFormat');

dayjs.extend(customParseFormat);

test('D MMMM parses 2 января, 2 ноября and 2 декабря into the same year', () => {
  const standalone = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
  const genitive = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  dayjs.locale({ name: 'ru-proof', months: standalone.concat(genitive) });

  assert.equal(dayjs('2023 2 января', 'YYYY D MMMM').toDate().toISOString(), '2023-01-02T00:00:00.000Z');
  assert.equal(dayjs('2023 2 ноября', 'YYYY D MMMM').toDate().toISOString(), '2023-11-02T00:00:00.000Z');
  assert.equal(dayjs('2023 2 декабря', 'YYYY D MMMM').toDate().toISOString(), '2023-12-02T00:00:00.000Z');
});
