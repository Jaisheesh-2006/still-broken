// A fake dayjs plugin: adds one method so a test can prove the plugin was loaded.
module.exports = (option, Dayjs) => {
  Dayjs.prototype.fakeYear = function fakeYear() {
    return this.$d.getUTCFullYear();
  };
};
