// A tiny stand-in for dayjs 2.0.0, used only by the run_repro tests.
class Dayjs {
  constructor(input) {
    this.$d = new Date(input);
  }

  toISOString() {
    return this.$d.toISOString();
  }

  valueOf() {
    return this.$d.valueOf();
  }
}

function dayjs(input) {
  return new Dayjs(input);
}

dayjs.extend = (plugin, option) => {
  plugin(option, Dayjs, dayjs);
  return dayjs;
};

dayjs.marker = '2.0.0';

module.exports = dayjs;
