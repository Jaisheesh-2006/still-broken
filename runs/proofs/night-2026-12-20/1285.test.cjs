const test = require('node:test');
const assert = require('node:assert/strict');
const dayjs = require('dayjs');

dayjs.extend(require('dayjs/plugin/customParseFormat'));

dayjs.locale('de', {
  name: 'de',
  weekdays: 'Sonntag_Montag_Dienstag_Mittwoch_Donnerstag_Freitag_Samstag'.split('_'),
  weekdaysShort: 'So._Mo._Di._Mi._Do._Fr._Sa.'.split('_'),
  weekdaysMin: 'So_Mo_Di_Mi_Do_Fr_Sa'.split('_'),
  months: 'Januar_Februar_März_April_Mai_Juni_Juli_August_September_Oktober_November_Dezember'.split('_'),
  monthsShort: 'Jan_Feb_Mär_Apr_Mai_Jun_Jul_Aug_Sep_Okt_Nov_Dez'.split('_'),
  ordinal: n => `${n}.`,
  formats: {
    LT: 'HH:mm',
    LTS: 'HH:mm:ss',
    L: 'DD.MM.YYYY',
    LL: 'D. MMMM YYYY',
    LLL: 'D. MMMM YYYY HH:mm',
    LLLL: 'dddd, D. MMMM YYYY HH:mm'
  }
});

test("dayjs('8. Dez 2020 15:22', { format: 'D. MMM YYYY HH:mm' }) returns a parsed date", () => {
  const fromString = dayjs('8. Dez 2020 15:22', 'D. MMM YYYY HH:mm');
  assert.equal(fromString.isValid(), true);

  const fromObject = dayjs('8. Dez 2020 15:22', { format: 'D. MMM YYYY HH:mm' });
  assert.equal(fromObject.isValid(), true);
  assert.equal(fromObject.valueOf(), fromString.valueOf());
});
