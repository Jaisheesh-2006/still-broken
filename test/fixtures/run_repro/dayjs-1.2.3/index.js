// A tiny stand-in for dayjs 1.2.3, used only by the run_repro tests. No network, no real dayjs.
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

// Lets a test tell which fake version it is really talking to.
dayjs.marker = '1.2.3';

module.exports = dayjs;
