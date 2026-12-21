import { createReferenceWorkspace as reference } from "../src/reference-workspace.ts";
import { Workspace } from "../src/workspace.ts";
import { decodeExperiment } from "../src/experiment.ts";
import mixed from "../dist/phase28/mixed.llmlab";

export function createReferenceWorkspace() {
  const key = new URLSearchParams(location.search).get("scenario");

  const w = key === "empty" ? new Workspace() : ["busy","residual"].includes(key) ? decodeExperiment(mixed).a.workspace : reference();
  function apply(action) {
    const r=w.dispatch({source:"GUI",id:"p28-admission",...action});
    if(!r.ok)throw Error(r.message);
  }
  if(key==="partial"){
    apply({type:"CREATE_DEVICE",device:{id:"g1",kind:"gpu",enabled:true,name:"GPU 1",capacityBytes:4294967296}});
    apply({type:"CONNECT_DEVICES",connection:{id:"has-g1",kind:"CONTAINS",from:"host",to:"g1"}});
    const {status,events,...settings}=w.snapshot.deployment;
    apply({type:"CONFIGURE_DEPLOYMENT",settings:{...settings,gpuLayers:31,
      gpuPlacement:{rule:"layer-shard-v1",shards:[{deviceId:"gpu",layers:16},{deviceId:"g1",layers:15}]}}});
  }
  if(key==="residual")apply({type:"ALLOCATE",allocations:[{id:"residual",ownerId:"engine",
    deviceId:"g1",kind:"KV_CACHE",requestedBytes:23,method:"analytical"}]});
  if(key==="busy"){apply({type:"START_SIMULATION"});apply({type:"PAUSE_SIMULATION"});}
  const before = JSON.stringify(w.snapshot);
  window.admissionLedgerUnchanged = () => before === JSON.stringify(w.snapshot);
  return w;
}
