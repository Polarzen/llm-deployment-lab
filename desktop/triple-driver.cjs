const shared = require("./tensor-expert-driver.cjs");
const tr = name => shared.id("tr-" + name);
const totals = {
  TR01: [136, 99, 99],
  TR02: [68, 68, 65],
  TR03: [136, 99, 96],
  TR04: [260, 223, null],
  "TR05-fit": [136, 99, 99],
  TR06: [136, 136, 130],
  TR07: [33, 33, 33],
  TR10: [204, 167, 164],
};
function tripleDriver(js, cdp, evidence) {
  return shared.tensorExpertDriver(js, cdp, evidence, {
    controlId: tr, prefix: "tr-", columns: ["serial", "pipeline", "shared"],
    entry: "expert-triple-mode", totals,
  });
}
module.exports = { ...shared, tr, totals, tripleDriver,
  makeEvidence: (mode, manual) => shared.makeEvidence(mode, manual, 40) };
