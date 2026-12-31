const shared = require("./triple-driver.cjs");
const tensor = require("./tensor-expert-driver.cjs");
const cs = name => shared.id("cs-" + name);
module.exports = { ...shared, cs,
  makeEvidence: (mode, manual) => tensor.makeEvidence(mode, manual, 41) };
