const { app } = require("electron");
const { start } = require("./main.cjs");
start().then(
  () => console.log("Simulation | Desktop window loaded from local bundle"),
  (error) => { console.error(error); app.exit(1); },
);
