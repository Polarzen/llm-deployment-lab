import {
  architectureRules,
  architectureSchemaNeeded,
  isLatentFault,
} from "./architecture-evidence.ts";
import { type ClusterArchive, readClusterArchive } from "./cluster-record.ts";
import { configRule, readStrictJson } from "./config-draft.ts";
import { type CutSearchArchive, readCutSearchArchive } from "./cut-search-record.ts";
import { type CutWindowArchive, readCutWindowArchive } from "./cut-window-record.ts";
import { simulateDeployment, workspaceContextCapacity } from "./deployment.ts";
import { resolveDeployment } from "./deployment-binding.ts";
import { engineVersions } from "./engine-versions.ts";
import { type BalanceArchive, readBalanceArchive } from "./expert-balance-record.ts";
import { type MigrationArchive, readMigrationArchive } from "./expert-migration-record.ts";
import { type RebalanceArchive, readRebalanceArchive } from "./expert-rebalance-record.ts";
import { type ExpertArchive, readExpertArchive } from "./expert-record.ts";
import { type Fault, faultLimit, faultRule } from "./faults.ts";
import { gpuPlacementRule } from "./gpu-sharding.ts";
import { type HybridArchive, readHybridArchive } from "./hybrid-record.ts";
import { inferenceRules, isNewEngine, simulationEngineVersions } from "./inference-frameworks.ts";
import { referenceModels, workspaceModels } from "./model-registry.ts";
import { type PipelineArchive, readPipelineArchive } from "./pipeline-record.ts";
import {
  decodeProject,
  type Position,
  projectLimit,
  requiresShardedProject,
  stoppedProjectInput,
} from "./project-file.ts";
import type { TensorManifest } from "./resource-evidence.ts";
import { phase3ResourceRules, resourceRules } from "./resource-evidence.ts";
import { type RoutingRecord, readRoutingRecords, routingRecordVersion } from "./routing-record.ts";
import { normalizedEvent } from "./run-record.ts";
import {
  makeTrace,
  replayTrace,
  runTraceVersion,
  type StoredTrace,
  validateTrace,
} from "./run-trace.ts";
import {
  readSchedulingRecords,
  type SchedulingRecord,
  schedulingRecordVersion,
} from "./scheduling-record.ts";
import { sharedPrefixRule } from "./shared-prefix.ts";
import { readTeachingManifest } from "./teaching-manifest.ts";
import { readTensorExpertArchive, type TensorExpertArchive } from "./tensor-expert-record.ts";
import { readTensorArchive, type TensorArchive } from "./tensor-record.ts";
import { readTripleArchive, type TripleArchive } from "./triple-record.ts";
import type { Workspace } from "./workspace.ts";

export type ScenarioId = "A" | "B";
export type Scenario = {
  workspace: Workspace;
  positions: Map<string, Position>;
  importedTrace?: StoredTrace;
  teachingManifest?: TensorManifest;
};
export type Experiment = {
  projectId: string;
  name: string;
  createdAt: string;
  active: ScenarioId;
  sourceSchema?: 1 | 2 | 3 | 4 | 5 | 6;
  fileSchema?: 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17 | 18 | 19 | 20 | 21 | 22;
  preCutWindowSchemaVersion?: Experiment["preCutSearchSchemaVersion"] | 21;
  cutWindow?: CutWindowArchive;
  preCutSearchSchemaVersion?:
    | 2
    | 3
    | 4
    | 5
    | 6
    | 7
    | 8
    | 9
    | 10
    | 11
    | 12
    | 13
    | 14
    | 15
    | 16
    | 17
    | 18
    | 19
    | 20;
  cutSearch?: CutSearchArchive;
  preTripleSchemaVersion?:
    | 2
    | 3
    | 4
    | 5
    | 6
    | 7
    | 8
    | 9
    | 10
    | 11
    | 12
    | 13
    | 14
    | 15
    | 16
    | 17
    | 18
    | 19;
  triple?: TripleArchive;
  preTensorExpertSchemaVersion?:
    | 2
    | 3
    | 4
    | 5
    | 6
    | 7
    | 8
    | 9
    | 10
    | 11
    | 12
    | 13
    | 14
    | 15
    | 16
    | 17
    | 18;
  tensorExpert?: TensorExpertArchive;
  preMigrationSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16 | 17;
  migration?: MigrationArchive;
  preRebalanceSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16;
  rebalance?: RebalanceArchive;
  preBalanceSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15;
  balance?: BalanceArchive;
  preExpertSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14;
  expert?: ExpertArchive;
  preHybridSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13;
  hybrid?: HybridArchive;
  preTensorSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12;
  tensor?: TensorArchive;
  prePipelineSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  pipeline?: PipelineArchive;
  preClusterSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10;
  cluster?: ClusterArchive;
  priorSchemaVersion?: 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  routingRecords?: readonly RoutingRecord[];
  fileBaseSchema?: 1 | 2 | 3 | 4 | 5 | 6 | 8;
  schedulingRecords?: readonly SchedulingRecord[];
  a: Scenario;
  b?: Scenario;
};
const rule = "offline-experiment/1";
const rules = { experiment: rule, config: configRule, faults: faultRule, engines: engineVersions };
const rules3 = {
  ...rules,
  experiment: "offline-experiment/2",
  resource: phase3ResourceRules,
  historicalResource: resourceRules,
};
const rules4 = {
  ...rules3,
  experiment: "offline-experiment/3",
  engines: simulationEngineVersions,
  inference: inferenceRules,
};
const rules5 = { ...rules4, experiment: "offline-experiment/4", architecture: architectureRules };
const rules6 = { ...rules5, experiment: "offline-experiment/5", sharedPrefix: sharedPrefixRule };
const rules8 = { ...rules6, sharding: gpuPlacementRule };
type Dict = Record<string, unknown>;
function record(input: unknown, required: string[], extra: string[] = []): Dict {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    required.some((key) => !Object.hasOwn(input, key)) ||
    Object.keys(input).some((key) => !required.includes(key) && !extra.includes(key))
  )
    throw new Error("Invalid experiment fields");
  return input as Dict;
}
function parseRules(input: unknown, version: 2 | 3 | 4 | 5 | 6): void {
  const expected =
    version === 6
      ? rules6
      : version === 5
        ? rules5
        : version === 4
          ? rules4
          : version === 3
            ? rules3
            : rules;
  const saved = record(input, Object.keys(expected));
  const engines = record(saved.engines, Object.keys(expected.engines));
  if (version === 6 && saved.sharedPrefix !== sharedPrefixRule)
    throw new Error("Unsupported shared prefix rule reference");
  if (version >= 5) {
    const rules = record(saved.architecture, Object.keys(architectureRules));
    if (rules.weights !== architectureRules.weights || rules.cache !== architectureRules.cache)
      throw new Error("Unsupported model architecture rule reference");
  }
  if (version >= 4) {
    const inference = record(saved.inference, Object.keys(inferenceRules));
    if (
      inference.vllm !== inferenceRules.vllm ||
      inference.sglang !== inferenceRules.sglang ||
      engines.vllm !== simulationEngineVersions.vllm ||
      engines.sglang !== simulationEngineVersions.sglang
    )
      throw new Error("Unsupported inference rule reference");
  }
  if (
    saved.experiment !== expected.experiment ||
    (version >= 3 &&
      (saved.resource !== rules3.resource ||
        saved.historicalResource !== rules3.historicalResource)) ||
    saved.config !== configRule ||
    saved.faults !== faultRule ||
    engines["llama.cpp"] !== engineVersions["llama.cpp"] ||
    engines.ollama !== engineVersions.ollama
  )
    throw new Error("Unsupported simulation rule reference");
}
function scenarioInput(project: Experiment, scene: Scenario, includeTrace?: boolean) {
  const run = includeTrace === true ? scene.workspace.lastRun : undefined;
  const trace = includeTrace === false ? undefined : run ? makeTrace(run) : scene.importedTrace;
  const state = scene.workspace.snapshot;
  return {
    workspace: stoppedProjectInput(
      scene.workspace,
      project.projectId,
      project.name,
      scene.positions,
      project.createdAt,
    ),
    ...(trace ? { trace } : {}),
    ...(scene.teachingManifest
      ? { teachingManifest: readTeachingManifest(scene.teachingManifest) }
      : {}),
    ...(state.configOrigin ? { configOrigin: state.configOrigin } : {}),
    ...(state.resourceProfile ? { resourceProfile: state.resourceProfile } : {}),
    faults: [...(state.faults ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  };
}
function restoreScenario(
  input: unknown,
  version: 2 | 3 | 4 | 5 | 6,
  allowShards = false,
): ReturnType<typeof decodeProject> & Pick<Scenario, "importedTrace" | "teachingManifest"> {
  const root = record(
    input,
    ["workspace", "faults"],
    ["trace", "configOrigin", ...(version >= 3 ? ["resourceProfile", "teachingManifest"] : [])],
  );
  if (!Array.isArray(root.faults) || root.faults.length > faultLimit)
    throw new Error("Invalid experiment fault count");
  const restored = decodeProject(
    JSON.stringify(root.workspace),
    version >= 4,
    version >= 5,
    version === 6,
    allowShards,
  );
  if (Object.hasOwn(root, "configOrigin"))
    restored.workspace.restoreConfigOrigin(root.configOrigin);
  if (Object.hasOwn(root, "resourceProfile")) {
    const result = restored.workspace.dispatch({
      type: "SET_RESOURCE_PROFILE",
      profile: root.resourceProfile,
      id: "experiment-load-resource",
      source: "PROJECT_LOAD",
    });
    if (!result.ok) throw new Error(result.message);
  }
  for (const fault of root.faults) {
    if (version < 5 && isLatentFault(fault))
      throw new Error("Legacy experiment cannot contain an MLA geometry fault");
    const outcome = restored.workspace.dispatch({
      type: "PUT_FAULT",
      fault: fault as Fault,
      id: "experiment-load-fault",
      source: "PROJECT_LOAD",
    });
    if (!outcome.ok) throw new Error(outcome.message);
  }
  const exercise = Object.hasOwn(root, "teachingManifest")
    ? { teachingManifest: readTeachingManifest(root.teachingManifest) }
    : {};
  if (!Object.hasOwn(root, "trace")) return { ...restored, ...exercise };
  const importedTrace = validateTrace(root.trace);
  if (importedTrace.versions.schemaVersion === 6 && !allowShards)
    throw new Error("Legacy experiment cannot contain a GPU sharding trace");
  if (version === 2 && importedTrace.versions.schemaVersion !== 1)
    throw new Error("Experiment schema v2 cannot contain a Phase 3 trace");
  if (version < 4 && importedTrace.versions.schemaVersion === 3)
    throw new Error("Legacy experiment cannot contain a Phase 16 trace");
  if (version < 5 && importedTrace.versions.schemaVersion === 4)
    throw new Error("Legacy experiment cannot contain a Phase 17 trace");
  if (version < 6 && importedTrace.versions.schemaVersion === 5)
    throw new Error("Legacy experiment cannot contain a shared prefix trace");
  if (importedTrace.versions.schemaVersion >= 3) {
    const replay = replayTrace(importedTrace);
    if (!replay.ok) throw new Error(`Invalid versioned trace at ${replay.at}: ${replay.reason}`);
  }
  return { ...restored, ...exercise, importedTrace };
}
function validateExtendedProjectJson(value: unknown, requireFiniteNumbers = false): void {
  if (requireFiniteNumbers && typeof value === "number" && !Number.isFinite(value))
    throw new Error("Non-finite JSON number");
  if (typeof value === "string" && !value.isWellFormed()) throw Error("Project is not valid UTF-8");
  if (!value || typeof value !== "object") return;
  for (const [key, child] of Object.entries(value)) {
    if (key === "__proto__" || key === "prototype" || key === "constructor")
      throw Error(`Dangerous JSON key: ${key}`);
    if (!key.isWellFormed()) throw Error("Project is not valid UTF-8");
    validateExtendedProjectJson(child, requireFiniteNumbers);
  }
}
export function decodeExperiment(text: string): Experiment {
  if (!text.isWellFormed()) throw new Error("Project is not valid UTF-8");
  const parsed = readStrictJson(text, projectLimit, 20);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw new Error("Invalid experiment");
  if ((parsed as Dict).schemaVersion === 22) {
    // Reject overflowing numbers before predecessor serialization can turn them into null.
    validateExtendedProjectJson(parsed, true);
    const { cutWindow, preCutWindowSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preCutWindowSchemaVersion !== "number" ||
      !Number.isInteger(preCutWindowSchemaVersion) ||
      preCutWindowSchemaVersion < 2 ||
      preCutWindowSchemaVersion > 21
    )
      throw new Error("Invalid preCutWindowSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preCutWindowSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 22,
      preCutWindowSchemaVersion:
        preCutWindowSchemaVersion as Experiment["preCutWindowSchemaVersion"],
      cutWindow: readCutWindowArchive(cutWindow, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 21) {
    validateExtendedProjectJson(parsed);
    const { cutSearch, preCutSearchSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preCutSearchSchemaVersion !== "number" ||
      !Number.isInteger(preCutSearchSchemaVersion) ||
      preCutSearchSchemaVersion < 2 ||
      preCutSearchSchemaVersion > 20
    )
      throw new Error("Invalid preCutSearchSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preCutSearchSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 21,
      preCutSearchSchemaVersion:
        preCutSearchSchemaVersion as Experiment["preCutSearchSchemaVersion"],
      cutSearch: readCutSearchArchive(cutSearch, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 20) {
    validateExtendedProjectJson(parsed);
    const { triple, preTripleSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preTripleSchemaVersion !== "number" ||
      !Number.isInteger(preTripleSchemaVersion) ||
      preTripleSchemaVersion < 2 ||
      preTripleSchemaVersion > 19
    )
      throw new Error("Invalid preTripleSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preTripleSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 20,
      preTripleSchemaVersion: preTripleSchemaVersion as Experiment["preTripleSchemaVersion"],
      triple: readTripleArchive(triple, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 19) {
    validateExtendedProjectJson(parsed);
    const { tensorExpert, preTensorExpertSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preTensorExpertSchemaVersion !== "number" ||
      !Number.isInteger(preTensorExpertSchemaVersion) ||
      preTensorExpertSchemaVersion < 2 ||
      preTensorExpertSchemaVersion > 18
    )
      throw new Error("Invalid preTensorExpertSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preTensorExpertSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 19,
      preTensorExpertSchemaVersion:
        preTensorExpertSchemaVersion as Experiment["preTensorExpertSchemaVersion"],
      tensorExpert: readTensorExpertArchive(tensorExpert, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 18) {
    validateExtendedProjectJson(parsed);
    const { migration, preMigrationSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preMigrationSchemaVersion !== "number" ||
      !Number.isInteger(preMigrationSchemaVersion) ||
      preMigrationSchemaVersion < 2 ||
      preMigrationSchemaVersion > 17
    )
      throw new Error("Invalid preMigrationSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preMigrationSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 18,
      preMigrationSchemaVersion:
        preMigrationSchemaVersion as Experiment["preMigrationSchemaVersion"],
      migration: readMigrationArchive(migration, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 17) {
    const { rebalance, preRebalanceSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preRebalanceSchemaVersion !== "number" ||
      !Number.isInteger(preRebalanceSchemaVersion) ||
      preRebalanceSchemaVersion < 2 ||
      preRebalanceSchemaVersion > 16
    )
      throw new Error("Invalid preRebalanceSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preRebalanceSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 17,
      preRebalanceSchemaVersion:
        preRebalanceSchemaVersion as Experiment["preRebalanceSchemaVersion"],
      rebalance: readRebalanceArchive(rebalance, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 16) {
    const { balance, preBalanceSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preBalanceSchemaVersion !== "number" ||
      !Number.isInteger(preBalanceSchemaVersion) ||
      preBalanceSchemaVersion < 2 ||
      preBalanceSchemaVersion > 15
    )
      throw Error("Invalid preBalanceSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preBalanceSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 16,
      preBalanceSchemaVersion: preBalanceSchemaVersion as Experiment["preBalanceSchemaVersion"],
      balance: readBalanceArchive(balance, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 15) {
    const { expert, preExpertSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preExpertSchemaVersion !== "number" ||
      !Number.isInteger(preExpertSchemaVersion) ||
      preExpertSchemaVersion < 2 ||
      preExpertSchemaVersion > 14
    )
      throw new Error("Invalid preExpertSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preExpertSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 15,
      preExpertSchemaVersion: preExpertSchemaVersion as Experiment["preExpertSchemaVersion"],
      expert: readExpertArchive(expert, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 14) {
    const { hybrid, preHybridSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preHybridSchemaVersion !== "number" ||
      !Number.isInteger(preHybridSchemaVersion) ||
      preHybridSchemaVersion < 2 ||
      preHybridSchemaVersion > 13
    )
      throw new Error("Invalid preHybridSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preHybridSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 14,
      preHybridSchemaVersion: preHybridSchemaVersion as Experiment["preHybridSchemaVersion"],
      hybrid: readHybridArchive(hybrid, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 13) {
    const { tensor, preTensorSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof preTensorSchemaVersion !== "number" ||
      !Number.isInteger(preTensorSchemaVersion) ||
      preTensorSchemaVersion < 2 ||
      preTensorSchemaVersion > 12
    )
      throw new Error("Invalid preTensorSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preTensorSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 13,
      preTensorSchemaVersion: preTensorSchemaVersion as Experiment["preTensorSchemaVersion"],
      tensor: readTensorArchive(tensor, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 12) {
    const { pipeline, prePipelineSchemaVersion, ...base } = parsed as Dict;
    if (
      typeof prePipelineSchemaVersion !== "number" ||
      !Number.isInteger(prePipelineSchemaVersion) ||
      prePipelineSchemaVersion < 2 ||
      prePipelineSchemaVersion > 11
    )
      throw Error("Invalid prePipelineSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: prePipelineSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 12,
      prePipelineSchemaVersion: prePipelineSchemaVersion as Experiment["prePipelineSchemaVersion"],
      pipeline: readPipelineArchive(pipeline, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 11) {
    const { cluster, preClusterSchemaVersion, ...base } = parsed as Dict;
    if (
      preClusterSchemaVersion !== 2 &&
      preClusterSchemaVersion !== 3 &&
      preClusterSchemaVersion !== 4 &&
      preClusterSchemaVersion !== 5 &&
      preClusterSchemaVersion !== 6 &&
      preClusterSchemaVersion !== 7 &&
      preClusterSchemaVersion !== 8 &&
      preClusterSchemaVersion !== 9 &&
      preClusterSchemaVersion !== 10
    )
      throw new Error("Invalid preClusterSchemaVersion");
    const old = decodeExperiment(
      JSON.stringify({ ...base, schemaVersion: preClusterSchemaVersion }),
    );
    return {
      ...old,
      fileSchema: 11,
      preClusterSchemaVersion,
      cluster: readClusterArchive(cluster, Boolean(old.b)),
    };
  }
  if ((parsed as Dict).schemaVersion === 10) {
    const { routing, priorSchemaVersion, ...base } = parsed as Dict;
    if (
      priorSchemaVersion !== 2 &&
      priorSchemaVersion !== 3 &&
      priorSchemaVersion !== 4 &&
      priorSchemaVersion !== 5 &&
      priorSchemaVersion !== 6 &&
      priorSchemaVersion !== 7 &&
      priorSchemaVersion !== 8 &&
      priorSchemaVersion !== 9
    )
      throw new Error("Invalid routing priorSchemaVersion");
    const old = decodeExperiment(JSON.stringify({ ...base, schemaVersion: priorSchemaVersion }));
    const routingRecords = readRoutingRecords(routing, Boolean(old.b));
    return { ...old, fileSchema: 10, priorSchemaVersion, routingRecords };
  }
  if ((parsed as Dict).schemaVersion === 1) {
    const old = decodeProject(text);
    return {
      projectId: old.projectId,
      name: old.name,
      createdAt: old.createdAt,
      active: "A",
      a: old,
      sourceSchema: 1,
    };
  }
  const fileVersion = (parsed as Dict).schemaVersion;
  const multi = fileVersion === 9;
  const outerVersion = multi ? ((parsed as Dict).baseSchemaVersion === 8 ? 8 : 7) : fileVersion;
  if (
    outerVersion !== 2 &&
    outerVersion !== 3 &&
    outerVersion !== 4 &&
    outerVersion !== 5 &&
    outerVersion !== 6 &&
    outerVersion !== 7 &&
    outerVersion !== 8
  )
    throw new Error("Unsupported experiment schema version");
  const root =
    outerVersion === 7 || multi
      ? record(
          parsed,
          ["schemaVersion", "baseSchemaVersion", "rules", "active", "a", "scheduling"],
          ["b"],
        )
      : record(
          parsed,
          ["schemaVersion", "rules", "active", "a"],
          outerVersion === 8 ? ["b", "scheduling"] : ["b"],
        );
  const version =
    outerVersion === 8 ? 6 : outerVersion === 7 ? root.baseSchemaVersion : outerVersion;
  if (version !== 2 && version !== 3 && version !== 4 && version !== 5 && version !== 6)
    throw new Error("Unsupported experiment schema version");
  const schedulingRecords =
    outerVersion === 7 || (outerVersion === 8 && Object.hasOwn(root, "scheduling"))
      ? readSchedulingRecords(root.scheduling, Object.hasOwn(root, "b"), multi)
      : undefined;
  if (outerVersion === 8) {
    const saved = record(root.rules, Object.keys(rules8));
    const { sharding, ...baseRules } = saved;
    if (sharding !== gpuPlacementRule) throw new Error("Unsupported GPU sharding rule");
    if (schedulingRecords?.length === 0) throw new Error("Empty scheduling records");
    parseRules(baseRules, 6);
  } else parseRules(root.rules, version);
  if (root.active !== "A" && root.active !== "B") throw new Error("Invalid active scene");
  const a = restoreScenario(root.a, version, outerVersion === 8);
  const b = Object.hasOwn(root, "b")
    ? restoreScenario(root.b, version, outerVersion === 8)
    : undefined;
  if (
    outerVersion !== 8 &&
    version === 6 &&
    ![a, b].some(
      (scene) =>
        (scene?.workspace.snapshot.deployment?.sharedPrefixTokens ?? 0) > 0 ||
        scene?.importedTrace?.versions.schemaVersion === 5,
    )
  )
    throw new Error("Experiment schema v6 requires shared prefix input or trace");
  if (
    version === 4 &&
    ![a, b].some(
      (scene) =>
        isNewEngine(scene?.workspace.snapshot.deployment?.engine) ||
        scene?.importedTrace?.versions.schemaVersion === 3,
    )
  )
    throw new Error("Experiment schema v4 requires Phase 16 deployment or trace");
  if (
    version === 5 &&
    ![a, b].some(
      (scene) =>
        scene &&
        (architectureSchemaNeeded(scene.workspace.snapshot) ||
          scene.importedTrace?.versions.schemaVersion === 4),
    )
  )
    throw new Error("Experiment schema v5 requires Phase 17 model, fault, or trace evidence");
  if (outerVersion === 7 && scenesWriteSchema([a, ...(b ? [b] : [])]) !== version)
    throw new Error("Experiment baseSchemaVersion does not match scenes and traces");
  if (
    outerVersion === 8 &&
    ![a, b].some(
      (scene) =>
        scene &&
        (requiresShardedProject(scene.workspace) ||
          scene.importedTrace?.versions.schemaVersion === 6),
    )
  )
    throw new Error("Experiment schema v8 requires GPU placement evidence");
  if (root.active === "B" && !b) throw new Error("Scene B is missing");
  if (b) {
    if (a.projectId !== b.projectId || a.name !== b.name || a.createdAt !== b.createdAt)
      throw new Error("Scenario project identity mismatch");
    a.workspace.freezeInputs();
  }
  return {
    projectId: a.projectId,
    name: a.name,
    createdAt: a.createdAt,
    active: root.active,
    sourceSchema: version,
    ...(outerVersion === 7 || outerVersion === 8
      ? {
          fileSchema: multi ? 9 : outerVersion,
          fileBaseSchema: outerVersion === 8 ? 8 : version,
          schedulingRecords,
        }
      : {}),
    a,
    b,
  };
}
export function projectWriteSchema(project: Experiment, includeTrace?: boolean): 2 | 3 | 4 | 5 | 6 {
  return scenesWriteSchema([project.a, ...(project.b ? [project.b] : [])], includeTrace);
}

function scenesWriteSchema(scenes: Scenario[], includeTrace?: boolean): 2 | 3 | 4 | 5 | 6 {
  const trace = (scene: Scenario) =>
    includeTrace === false
      ? undefined
      : includeTrace === true && scene.workspace.lastRun
        ? runTraceVersion(scene.workspace.lastRun)
        : scene.importedTrace?.versions.schemaVersion;
  if (
    scenes.some(
      (scene) =>
        (scene.workspace.snapshot.deployment?.sharedPrefixTokens ?? 0) > 0 || trace(scene) === 5,
    )
  )
    return 6;
  if (
    scenes.some((scene) => architectureSchemaNeeded(scene.workspace.snapshot) || trace(scene) === 4)
  )
    return 5;
  if (
    scenes.some(
      (scene) => isNewEngine(scene.workspace.snapshot.deployment?.engine) || trace(scene) === 3,
    )
  )
    return 4;
  return scenes.some(
    (scene) =>
      scene.workspace.snapshot.resourceProfile || scene.teachingManifest || trace(scene) === 2,
  )
    ? 3
    : 2;
}

export function needsExperimentV8(project: Experiment, includeTrace?: boolean) {
  return [project.a, project.b].some(
    (scene) =>
      scene &&
      (requiresShardedProject(scene.workspace) ||
        (includeTrace === true && scene.workspace.lastRun
          ? runTraceVersion(scene.workspace.lastRun) === 6
          : includeTrace !== false && scene.importedTrace?.versions.schemaVersion === 6)),
  );
}

/** The file envelope is independent of the deployment schema used by sweep plans. */
export function legacyExperimentEnvelope(
  project: Experiment,
  includeTrace?: boolean,
): 7 | 8 | 9 | undefined {
  if (project.schedulingRecords?.some((r) => r.source.sharding)) return 9;
  if (needsExperimentV8(project, includeTrace)) return 8;
  return project.schedulingRecords?.length ? 7 : undefined;
}

export function experimentEnvelope(
  project: Experiment,
  includeTrace?: boolean,
): Experiment["fileSchema"] {
  if (project.cutWindow?.records.length) return 22;
  if (project.cutSearch?.records.length) return 21;
  if (project.triple && (project.triple.setups.length || project.triple.records.length)) return 20;
  if (
    project.tensorExpert &&
    (project.tensorExpert.setups.length || project.tensorExpert.records.length)
  )
    return 19;
  if (project.migration && (project.migration.setups.length || project.migration.records.length))
    return 18;
  if (project.rebalance && (project.rebalance.setups.length || project.rebalance.records.length))
    return 17;
  if (project.balance && (project.balance.setups.length || project.balance.records.length))
    return 16;
  if (project.expert && (project.expert.setups.length || project.expert.records.length)) return 15;
  if (project.hybrid && (project.hybrid.setups.length || project.hybrid.records.length)) return 14;
  if (project.tensor && (project.tensor.setups.length || project.tensor.records.length)) return 13;
  if (project.pipeline && (project.pipeline.setups.length || project.pipeline.records.length))
    return 12;
  if (project.cluster && (project.cluster.setups.length || project.cluster.records.length))
    return 11;
  return project.routingRecords?.length ? 10 : legacyExperimentEnvelope(project, includeTrace);
}

export function encodeExperiment(project: Experiment, includeTrace?: boolean): string {
  return encodeExperimentText(project, includeTrace, false);
}

function encodeExperimentText(
  project: Experiment,
  includeTrace: boolean | undefined,
  compact: boolean,
): string {
  const { cutWindow, cutSearch, triple, tensorExpert, migration, rebalance } = project;
  if (cutWindow?.records.length) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, cutWindow: undefined }, includeTrace, true),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 22,
      preCutWindowSchemaVersion: old.schemaVersion,
      cutWindow,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B (${size - projectLimit} B over). ` +
          `You can remove from ${cutWindow.records.length} cut window records.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (cutSearch?.records.length) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, cutSearch: undefined }, includeTrace, true),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 21,
      preCutSearchSchemaVersion: old.schemaVersion,
      cutSearch,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B (${size - projectLimit} B over). ` +
          `You can remove from ${cutSearch.records.length} cut search records.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (triple && (triple.setups.length || triple.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, triple: undefined }, includeTrace, true),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 20,
      preTripleSchemaVersion: old.schemaVersion,
      triple,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B (${size - projectLimit} B over). ` +
          `You can remove from ${triple.setups.length} triple setups and ${triple.records.length} triple records.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (tensorExpert && (tensorExpert.setups.length || tensorExpert.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, tensorExpert: undefined }, includeTrace, true),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 19,
      preTensorExpertSchemaVersion: old.schemaVersion,
      tensorExpert,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B (${size - projectLimit} B over). ` +
          `You can remove from ${tensorExpert.setups.length} tensor-expert setups and ${tensorExpert.records.length} tensor-expert records.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (migration && (migration.setups.length || migration.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, migration: undefined }, includeTrace, true),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 18,
      preMigrationSchemaVersion: old.schemaVersion,
      migration,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B (${size - projectLimit} B over). ` +
          `You can remove from ${migration.setups.length} migration setups and ${migration.records.length} migration records.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (rebalance && (rebalance.setups.length || rebalance.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, rebalance: undefined }, includeTrace, true),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 17,
      preRebalanceSchemaVersion: old.schemaVersion,
      rebalance,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B (${size - projectLimit} B over). ` +
          `You can remove from ${rebalance.setups.length} rebalance setups and ${rebalance.records.length} rebalance records.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (project.balance && (project.balance.setups.length || project.balance.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, balance: undefined }, includeTrace, compact),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 16,
      preBalanceSchemaVersion: old.schemaVersion,
      balance: project.balance,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B. Remove a balance record or setup explicitly.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (project.expert && (project.expert.setups.length || project.expert.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, expert: undefined }, includeTrace, compact),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 15,
      preExpertSchemaVersion: old.schemaVersion,
      expert: project.expert,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B. Remove an expert record or setup explicitly.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (project.hybrid && (project.hybrid.setups.length || project.hybrid.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, hybrid: undefined }, includeTrace, compact),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 14,
      preHybridSchemaVersion: old.schemaVersion,
      hybrid: project.hybrid,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B. Remove a hybrid record or setup explicitly.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (project.tensor && (project.tensor.setups.length || project.tensor.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, tensor: undefined }, includeTrace, compact),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 13,
      preTensorSchemaVersion: old.schemaVersion,
      tensor: project.tensor,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B. Remove a tensor record or setup explicitly.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (project.pipeline && (project.pipeline.setups.length || project.pipeline.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, pipeline: undefined }, includeTrace, compact),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 12,
      prePipelineSchemaVersion: old.schemaVersion,
      pipeline: project.pipeline,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B. Remove a pipeline record or setup explicitly.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (project.cluster && (project.cluster.setups.length || project.cluster.records.length)) {
    const old = JSON.parse(
      encodeExperimentText({ ...project, cluster: undefined }, includeTrace, compact),
    ) as Dict;
    const text = JSON.stringify({
      ...old,
      schemaVersion: 11,
      preClusterSchemaVersion: old.schemaVersion,
      cluster: project.cluster,
    });
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B. Remove a cluster record or setup explicitly.`,
      );
    decodeExperiment(text);
    return text;
  }
  if (project.routingRecords?.length) {
    const oldText = encodeExperimentText(
      { ...project, routingRecords: undefined },
      includeTrace,
      compact,
    );
    const old = JSON.parse(oldText) as Dict;
    const text = JSON.stringify(
      {
        ...old,
        schemaVersion: 10,
        priorSchemaVersion: old.schemaVersion,
        routing: { version: routingRecordVersion, records: project.routingRecords },
      },
      null,
      compact ? undefined : 2,
    );
    const size = new TextEncoder().encode(text).length;
    if (size > projectLimit)
      throw new Error(
        `Experiment exceeds 1 MiB: ${size} / ${projectLimit} UTF-8 B. Remove a routing record or explicitly omit an attached trace.`,
      );
    decodeExperiment(text);
    return text;
  }
  const a = scenarioInput(project, project.a, includeTrace);
  const b = project.b ? scenarioInput(project, project.b, includeTrace) : undefined;
  const schemaVersion = projectWriteSchema(project, includeTrace);
  const sharded = needsExperimentV8(project, includeTrace);
  const envelope = legacyExperimentEnvelope(project, includeTrace);
  const multi = envelope === 9;
  const scheduling = multi
    ? {
        version: 2,
        records: project.schedulingRecords?.map((record) => ({
          kind: record.source.sharding ? "sharded" : "single",
          record,
        })),
      }
    : project.schedulingRecords?.length
      ? { version: schedulingRecordVersion, records: project.schedulingRecords }
      : undefined;
  const text = JSON.stringify(
    {
      schemaVersion: envelope ?? schemaVersion,
      ...(scheduling
        ? {
            ...(multi
              ? { baseSchemaVersion: sharded ? 8 : schemaVersion }
              : sharded
                ? {}
                : { baseSchemaVersion: schemaVersion }),
            scheduling,
          }
        : {}),
      rules: sharded
        ? rules8
        : schemaVersion === 6
          ? rules6
          : schemaVersion === 5
            ? rules5
            : schemaVersion === 4
              ? rules4
              : schemaVersion === 3
                ? rules3
                : rules,
      active: project.active,
      a,
      ...(b ? { b } : {}),
    },
    null,
    compact ? undefined : 2,
  );
  const sizeBytes = new TextEncoder().encode(text).length;
  if (sizeBytes > projectLimit)
    throw new Error(
      `Experiment exceeds 1 MiB: ${sizeBytes} / ${projectLimit} UTF-8 B. Remove an experiment or explicitly omit an attached trace if applicable.`,
    );
  if (a.trace || b?.trace || scheduling) {
    try {
      // Validate the exact bytes and outer schema that the Open path will see.
      decodeExperiment(text);
    } catch (error) {
      const reason = error instanceof Error ? error.message : "Unsupported trace";
      if (a.trace || b?.trace)
        throw new Error(
          `Cannot save project with trace: ${reason}. Save without trace explicitly if needed.`,
        );
      throw new Error(`Cannot save project: ${reason}.`);
    }
  }
  return text;
}
export function activeScene(project: Experiment): Scenario {
  return project.active === "B" && project.b ? project.b : project.a;
}
function canSwitch(workspace: Workspace): boolean {
  const status = workspace.snapshot.deployment?.status;
  return status !== "running" && status !== "paused";
}
export function switchScene(project: Experiment, active: ScenarioId): Experiment {
  if (active === "B" && !project.b) throw new Error("Copy A before switching to B");
  if (active !== project.active && !canSwitch(activeScene(project).workspace))
    throw new Error("Stop the active run before switching scenes");
  return { ...project, active };
}
export function copyBaseline(project: Experiment): Experiment {
  const a = project.a.workspace.snapshot;
  const b = project.b?.workspace.snapshot;
  if (
    !a.deployment ||
    a.deployment.status !== "idle" ||
    a.allocations.length ||
    (b?.deployment && b.deployment.status !== "idle") ||
    b?.allocations.length
  )
    throw new Error("Stop A and any existing B before copying");
  const clone = restoreScenario(
    scenarioInput(project, project.a, false),
    scenesWriteSchema([project.a], false),
    requiresShardedProject(project.a.workspace),
  );
  project.a.workspace.freezeInputs();
  return { ...project, b: clone, active: "B" };
}

function summary(workspace: Workspace) {
  const state = workspace.snapshot;
  const plan = state.deployment;
  const events = plan?.events ?? [];
  const catalog = referenceModels.find((entry) => entry.id === plan?.model);
  const fixture = workspaceModels.some((entry) => entry.id === plan?.model);
  const source = !plan
    ? null
    : catalog
      ? catalog.source
      : fixture
        ? "Synthetic · built-in"
        : state.customModels.some((entry) => entry.id === plan.model)
          ? "Manual metadata · external source Unknown"
          : null;
  const resources = events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED");
  const exact = Object.create(null) as Record<string, number | null>;
  exact.weights = resources?.after.weightBytes ?? null;
  exact.kv = resources?.after.kvBytes ?? null;
  const multiGpu = (plan?.gpuPlacement?.shards.length ?? 0) > 1;
  const lastCards = workspace.diagnoses.at(-1)?.gpuShards;
  exact.gpu = multiGpu ? null : (resources?.after.capacity?.gpu.requiredBytes ?? null);
  exact.ram = resources?.after.capacity?.ram.requiredBytes ?? null;
  exact.storage = resources?.after.capacity?.storage?.requiredBytes ?? null;
  const kv = events.find((event) => event.type === "KV_CACHE_ESTIMATED");
  const observed = kv?.after.kvBytes;
  const legacyHalf =
    !state.resourceProfile && typeof observed === "number" && observed % 2 === 0
      ? observed / 2
      : null;
  const split = kv?.diagnostic.inputs as { kBytes?: unknown; vBytes?: unknown } | undefined;
  exact.k = typeof split?.kBytes === "number" ? split.kBytes : legacyHalf;
  exact.v = typeof split?.vBytes === "number" ? split.vBytes : legacyHalf;
  let upperContext: ReturnType<typeof workspaceContextCapacity> | null = null;
  let capacityNote = "Stop the simulation to query the context bound";
  if (plan?.status === "idle") {
    try {
      upperContext = workspaceContextCapacity(state);
      capacityNote = "";
    } catch (error) {
      capacityNote = error instanceof Error ? error.message : String(error);
    }
  }
  function pool(kind: string) {
    const binding = kind === "gpu" && plan ? resolveDeployment(state, plan) : null;
    const resource =
      kind === "gpu" && binding?.ok
        ? binding.selectedGpus.map((row) => row.device)
        : state.devices.filter((device) => device.kind === kind && device.enabled);
    if (resource.length !== 1) return { capacity: null, reserved: null };
    return {
      capacity: resource[0].capacityBytes ?? null,
      reserved: resource[0].reservedBytes ?? 0,
    };
  }
  const file = resources?.diagnostic.inputs as
    | { fileEvidence?: { bytes?: number | null } }
    | undefined;
  return {
    model: plan?.model ?? null,
    modelSource: source,
    customProfile: state.customModels.find((entry) => entry.id === plan?.model) ?? null,
    faultPlan: [...(state.faults ?? [])].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    topology: {
      devices: state.devices
        .map(({ capacityBytes: _capacity, reservedBytes: _reserved, ...device }) => device)
        .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      connections: [...state.connections].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      environments: [...state.environments].sort((a, b) =>
        a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0,
      ),
      engineDeviceId: plan?.engineDeviceId ?? null,
      modelDeviceId: plan?.modelDeviceId ?? null,
    },
    terminal: events.at(-1)
      ? { type: events.at(-1)?.type, rule: events.at(-1)?.diagnostic.rule }
      : null,
    kvRule: plan
      ? isNewEngine(plan.engine)
        ? inferenceRules[plan.engine]
        : (state.resourceProfile?.rule ?? resourceRules)
      : null,
    kvLayout: plan ? (state.resourceProfile?.kvLayout ?? "f16-f16") : null,
    upperContext,
    capacityNote,
    engine: plan?.engine ?? null,
    engineVersion: plan ? simulationEngineVersions[plan.engine] : null,
    context: plan?.context ?? null,
    parallel: plan?.parallel ?? null,
    gpuLayers: plan?.gpuLayers ?? null,
    precision: plan?.precision ?? null,
    storedFileBytes: file?.fileEvidence?.bytes ?? null,
    pools: { gpu: pool("gpu"), ram: pool("ram"), storage: pool("storage") },
    status: plan?.status ?? "unconfigured",
    gpuPlacement: plan?.gpuPlacement ?? null,
    gpuShards: lastCards ?? [],
    exact,
    events,
  };
}
export function compareScenarios(project: Experiment) {
  if (!project.b) return null;
  const a = summary(project.a.workspace);
  const b = summary(project.b.workspace);
  const count = Math.max(a.events.length, b.events.length);
  let difference: { step: number; a: string | null; b: string | null } | null = null;
  const inputChanges = Object.keys(a).filter(
    (key) =>
      ![
        "events",
        "exact",
        "status",
        "storedFileBytes",
        "terminal",
        "modelSource",
        "upperContext",
        "capacityNote",
        "gpuShards",
      ].includes(key) &&
      JSON.stringify(a[key as keyof typeof a]) !== JSON.stringify(b[key as keyof typeof b]),
  );
  for (let i = 0; i < count; i++) {
    const before = a.events[i],
      after = b.events[i];
    if (
      JSON.stringify(before && normalizedEvent(before)) !==
      JSON.stringify(after && normalizedEvent(after))
    ) {
      difference = { step: i + 1, a: before?.type ?? null, b: after?.type ?? null };
      break;
    }
  }
  const byteDelta = Object.fromEntries(
    Object.keys(a.exact).map((key) => [
      key,
      a.exact[key] === null || b.exact[key] === null ? null : b.exact[key] - a.exact[key],
    ]),
  );
  const aBound = a.upperContext,
    bBound = b.upperContext;
  const tokenDelta =
    aBound?.status === "bounded" && bBound?.status === "bounded" && aBound.scope === bBound.scope
      ? bBound.max.context - aBound.max.context
      : null;
  return { a, b, byteDelta, tokenDelta, difference, inputChanges };
}

export function previewGpuResize(scene: Scenario, capacityBytes: number) {
  const state = scene.workspace.snapshot;
  const deployment = state.deployment;
  if (
    scene.workspace.inputsFrozen ||
    !deployment ||
    !["idle", "failed"].includes(deployment.status)
  )
    throw new Error("Select an editable, stopped scenario before previewing");
  const binding = resolveDeployment(state, deployment);
  if (!binding.ok || binding.selectedGpus.length > 1)
    throw new Error("单池扩容只适用于一张已选 GPU；多卡请在拓扑中调整指定设备");
  const gpu = binding.gpu;
  if (!gpu || !Number.isSafeInteger(capacityBytes) || capacityBytes < (gpu.reservedBytes ?? 0))
    throw new Error("Invalid virtual GPU capacity");
  const altered = structuredClone(state);
  const revised = altered.devices.find((device) => device.id === gpu.id);
  if (!revised) throw new Error("Virtual GPU not found");
  revised.capacityBytes = capacityBytes;
  const before = simulateDeployment(state, deployment);
  const after = simulateDeployment(altered, deployment);
  const show = (run: typeof before) => ({
    status: run.status,
    capacity:
      run.events.find((event) => event.type === "RESOURCE_CHECK_COMPLETED")?.after.capacity?.gpu ??
      null,
  });
  return {
    revision: state.revision,
    target: gpu.id,
    beforeBytes: gpu.capacityBytes,
    capacityBytes,
    before: show(before),
    after: show(after),
  };
}
