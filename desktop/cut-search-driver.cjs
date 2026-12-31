const shared = require("./triple-driver.cjs");
const cs = name => shared.id("cs-" + name);
module.exports = { ...shared, cs,
  makeEvidence: (mode, manual) => shared.makeEvidence(mode, manual, 41) };
