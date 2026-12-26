import { transferredBytes } from "./cluster-source.ts";
import { hybridDirection, hybridPlans, readHybridSource } from "./hybrid-source.ts";
import { hybridTransfers } from "./hybrid-trace.ts";
import type {
  HybridColumn,
  HybridComparison,
  HybridDirection,
  HybridEvent,
  HybridKind,
  HybridMessage,
  HybridObservation,
  HybridPlan,
  HybridRow,
  HybridRun,
  HybridSource,
} from "./hybrid-types.ts";
import { ringBlock } from "./tensor-ring.ts";
import type { RingPhase, TensorLink } from "./tensor-types.ts";

type Part = NonNullable<HybridMessage["part"]>;
type Activity = "entrance" | "ready" | "compute" | "collective" | "forward" | "feedback";

type RequestState = {
  index: number;
  row: HybridRow;
  planned: number;
  logical: number;
  working: number[];
  activity: Activity | null;
  since: number;
  token: number;
  ready: number;
  returning: boolean;
  admitted: boolean;
  reserved: boolean;
  terminal: boolean;
  handoff: TransferGroup | null;
};

type StageState = {
  index: number;
  first: number;
  last: number;
  local: Record<Part, number[]>;
  duration: Record<Part, number>;
  queue: RequestState[];
  work: Work | null;
};

type Work = {
  request: RequestState;
  layer: number;
  part: Part;
  start: number;
  round: number;
  group: TransferGroup | null;
};

type Lane = {
  stats: HybridDirection;
  link: TensorLink;
  queue: Message[];
  active: Message | null;
};

type Message = {
  view: HybridMessage;
  lane: Lane;
  request: RequestState;
  group: TransferGroup;
  finish: number;
};

type TransferGroup = { messages: Message[]; remaining: number };

type Replay = {
  step?: number;
  point?: Partial<HybridMessage>;
  observation?: HybridObservation;
  match?: number;
};

const kindPriority = { forward: 0, feedback: 1, ring: 2 };

function compareMessages(a: Message, b: Message): number {
  const x = a.view;
  const y = b.view;
  return (
    x.ready - y.ready ||
    x.stage - y.stage ||
    a.request.index - b.request.index ||
    x.token - y.token ||
    kindPriority[x.kind] - kindPriority[y.kind] ||
    (x.layer ?? -1) - (y.layer ?? -1) ||
    Number(x.part === "ffn") - Number(y.part === "ffn") ||
    Number(x.phase === "all-gather") - Number(y.phase === "all-gather") ||
    (x.round ?? -1) - (y.round ?? -1) ||
    x.sender - y.sender ||
    x.receiver - y.receiver
  );
}

function compareReady(a: RequestState, b: RequestState): number {
  return (
    a.ready - b.ready ||
    Number(b.returning) - Number(a.returning) ||
    a.index - b.index ||
    a.token - b.token
  );
}

function directionKey(link: TensorLink): string {
  return JSON.stringify([link.from, link.fromGpu, link.to, link.toGpu]);
}

function promote(activity: Activity | null, request: RequestState, step: number): void {
  if (request.activity !== null) request.row[request.activity] += step - request.since;
  request.activity = activity;
  request.since = step;
}

function bytesAt(message: Message, step: number): number {
  const { start, bytes } = message.view;
  if (start === null) return 0;
  const elapsed = Math.min(message.finish, step) - start;
  return transferredBytes(bytes, elapsed, message.lane.link);
}

function emptyRun(plan: HybridPlan): HybridRun {
  return {
    plan,
    rows: [],
    ranks: [],
    stages: [],
    directions: [],
    firstToken: null,
    firstDelivery: null,
    lastDelivery: null,
    end: null,
    exposure: 0,
    sent: 0,
    remote: 0,
    ring: 0,
    forward: 0,
    feedback: 0,
    rounds: 0,
    collectives: 0,
    messages: 0,
    deliveredTokens: 0,
    discardedTokens: 0,
    landmarks: { ring: null, forward: null, contention: null, fault: null, delivery: null },
  };
}

function* simulate(
  source: HybridSource,
  plan: HybridPlan,
  replay?: Replay,
): Generator<void, HybridRun> {
  const run = emptyRun(plan);
  if (plan.blockers.length || plan.bound === null) return run;
  const { settings } = source;
  const { cards, degree, window } = plan;
  const stageCount = plan.layers.length;
  const vector = plan.geometry.vector;
  const chunk = degree > 1 ? vector / degree : 0;
  const ranksPerRound = degree - 1;
  const roundCount = 2 * ranksPerRound;
  const at = (stage: number, rank: number) => stage * degree + rank;

  const availableLinks = new Map(
    settings.links.filter((link) => link.enabled).map((link) => [directionKey(link), link]),
  );
  const lanesByKey = new Map<string, Lane>();
  function resolveLane(from: number, to: number): Lane {
    const direction = hybridDirection(cards[from], cards[to]);
    const known = lanesByKey.get(direction);
    if (known) return known;
    const link = availableLinks.get(direction);
    if (!link) throw new Error(`Missing prechecked hybrid direction ${direction}`);
    const stats: HybridDirection = {
      direction,
      remote: link.from !== link.to,
      sent: 0,
      busy: 0,
      queued: 0,
      completed: 0,
      ring: 0,
      forward: 0,
      feedback: 0,
    };
    const lane: Lane = { stats, link, queue: [], active: null };
    lanesByKey.set(direction, lane);
    return lane;
  }

  const ringLanes = plan.layers.map((_, stage) =>
    degree === 1
      ? []
      : Array.from({ length: degree }, (_, rank) =>
          resolveLane(at(stage, rank), at(stage, (rank + 1) % degree)),
        ),
  );
  const forwardLanes = plan.layers
    .slice(1)
    .map((_, stage) =>
      Array.from({ length: degree }, (_, rank) =>
        resolveLane(at(stage, rank), at(stage + 1, rank)),
      ),
    );
  const feedbackLane = stageCount === 1 ? null : resolveLane(at(stageCount - 1, 0), at(0, 0));
  const lanes = [...lanesByKey.values()].sort((a, b) =>
    a.stats.direction < b.stats.direction ? -1 : Number(a.stats.direction > b.stats.direction),
  );
  run.directions = lanes.map(({ stats }) => stats);

  let first = 1;
  const stages: StageState[] = plan.layers.map((length, index) => {
    const local = {
      attention: cards
        .slice(at(index, 0), at(index + 1, 0))
        .map(({ multiplier }) => Math.ceil(settings.attention / degree) * multiplier),
      ffn: cards
        .slice(at(index, 0), at(index + 1, 0))
        .map(({ multiplier }) => Math.ceil(settings.feedForward / degree) * multiplier),
    };
    const stage: StageState = {
      index,
      first,
      last: first + length - 1,
      local,
      duration: { attention: Math.max(...local.attention), ffn: Math.max(...local.ffn) },
      queue: [],
      work: null,
    };
    first += length;
    return stage;
  });
  run.stages = stages.map(({ index: stage }) => ({ stage, compute: 0, collective: 0, busy: 0 }));
  run.ranks = cards.map(({ global, weight }) => ({
    global,
    peak: weight,
    peakStep: 0,
    peakOrder: 0,
    peakRequests: [],
    busy: 0,
    wait: 0,
    syncWait: 0,
    sent: 0,
    received: 0,
  }));

  const slotUnit = settings.engine === "vllm" ? 16 : 1;
  const requests: RequestState[] = settings.requests.map((request, index) => {
    const logical = request.inputTokens + request.outputTokens;
    const slots = Math.ceil(logical / slotUnit) * slotUnit;
    const working = cards.map((card) => card.kvPerSlot * slots + card.activation + card.scratch);
    const shortages = cards.map((card, rank) =>
      Math.max(0, working[rank] - (card.available - card.weight)),
    );
    return {
      index,
      row: {
        id: request.id,
        arrival: request.arrivalStep,
        start: null,
        release: null,
        end: request.arrivalStep,
        status: "rejected",
        reason: null,
        outputs: 0,
        slots,
        shortages,
        entrance: 0,
        ready: 0,
        compute: 0,
        collective: 0,
        forward: 0,
        feedback: 0,
      },
      planned: request.outputTokens,
      logical,
      working,
      activity: null,
      since: request.arrivalStep,
      token: 1,
      ready: request.arrivalStep,
      returning: false,
      admitted: false,
      reserved: false,
      terminal: false,
      handoff: null,
    };
  });
  run.rows = requests.map(({ row }) => row);
  const arrivals = requests
    .slice()
    .sort((a, b) => a.row.arrival - b.row.arrival || a.index - b.index);
  const faults = settings.offline
    .map((fault, index) => ({ ...fault, index }))
    .filter((fault) =>
      cards.some(
        (card) => card.node === fault.node && (fault.gpu === null || card.gpu === fault.gpu),
      ),
    );
  const offline = Math.min(...faults.map(({ step }) => step));

  let step = 0;
  let previous: number | null = null;
  let order = 0;
  let arrivalIndex = 0;
  let unresolved = requests.length;
  let occupied = 0;
  let holding = 0;
  let exposedSince = 0;
  let viable = true;
  let resident = true;
  let entranceDirty = true;
  const usage = cards.map(({ weight }) => weight);
  const entrance: RequestState[] = [];
  const tracked = replay?.step;
  const pointEntries = Object.entries(replay?.point ?? {}) as [
    keyof HybridMessage,
    HybridMessage[keyof HybridMessage],
  ][];
  const matchOnSettlement = pointEntries.some(
    ([key]) => key === "start" || key === "end" || key === "sent" || key === "complete",
  );
  function match(view: HybridMessage): void {
    if (
      replay?.point &&
      (replay.match === undefined || view.ready < replay.match) &&
      pointEntries.every(([key, value]) => view[key] === value)
    ) {
      replay.match = view.ready;
    }
  }
  const events: HybridEvent[] = [];
  const visibleMessages = new Set<Message>();

  function emit(
    type: string,
    request: RequestState | null = null,
    stage: number | null = null,
    detail = "",
  ): number {
    const index = order++;
    if (step === tracked)
      events.push({ order: index, type, request: request?.row.id ?? null, stage, detail });
    return index;
  }

  function release(request: RequestState): void {
    if (!request.reserved) return;
    request.reserved = false;
    request.row.release = step;
    entranceDirty = true;
    for (const rank of run.ranks) usage[rank.global] -= request.working[rank.global];
    holding--;
    if (holding === 0) run.exposure += step - exposedSince;
    emit("release", request);
  }

  function terminate(
    request: RequestState,
    status: HybridRow["status"],
    reason: string | null,
    detail: string = reason ?? "",
  ): void {
    promote(null, request, step);
    release(request);
    if (request.admitted) {
      request.admitted = false;
      occupied--;
      entranceDirty = true;
    }
    request.terminal = true;
    unresolved--;
    request.row.end = step;
    request.row.status = status;
    request.row.reason = reason;
    if (status === "delivered") {
      run.firstDelivery ??= step;
      run.lastDelivery = step;
      run.landmarks.delivery = step;
      run.deliveredTokens += request.row.outputs;
    }
    if (status === "failed") run.discardedTokens += request.row.outputs;
    emit(status, request, null, detail);
  }

  function ready(stage: number, request: RequestState, returning = false): void {
    request.ready = step;
    request.returning = returning;
    promote("ready", request, step);
    stages[stage].queue.push(request);
    emit("stage-ready", request, stage);
  }

  function returnToken(request: RequestState): void {
    run.firstToken ??= step;
    emit("token-returned", request);
    if (request.token === request.planned) {
      terminate(request, "delivered", null);
    } else {
      request.token++;
      ready(0, request, true);
    }
  }

  function offer(
    kind: HybridKind,
    from: number,
    sender: number,
    receiver: number,
    lane: Lane,
    request: RequestState,
    group: TransferGroup,
    work?: Work,
  ): void {
    const round = work ? work.round % ranksPerRound : null;
    const phase: RingPhase | null = work
      ? work.round < ranksPerRound
        ? "reduce-scatter"
        : "all-gather"
      : null;
    const view: HybridMessage = {
      kind,
      request: request.row.id,
      token: request.token,
      stage: from,
      sender,
      receiver,
      direction: lane.stats.direction,
      ready: step,
      start: null,
      end: null,
      bytes: kind === "ring" ? chunk : kind === "forward" ? vector : 4,
      sent: 0,
      complete: false,
      layer: work?.layer ?? null,
      part: work?.part ?? null,
      phase,
      round,
      block: phase === null || round === null ? null : ringBlock(sender, degree, phase, round),
    };
    const message: Message = { view, lane, request, group, finish: Infinity };
    group.messages.push(message);
    group.remaining++;
    lane.queue.push(message);
    run.messages++;
    if (kind === "ring") run.landmarks.ring ??= step;
    if (kind === "forward") run.landmarks.forward ??= step;
    if (!matchOnSettlement) match(view);
    emit(
      `${kind}-ready`,
      request,
      from,
      step === tracked ? `${sender}→${receiver} ${lane.stats.direction}` : "",
    );
  }

  function newRound(stage: StageState, work: Work): void {
    work.start = step;
    work.group = { messages: [], remaining: 0 };
    for (const [rank, lane] of ringLanes[stage.index].entries()) {
      offer("ring", stage.index, rank, (rank + 1) % degree, lane, work.request, work.group, work);
    }
  }

  function accountMessage(message: Message, completed: boolean): void {
    const { view, lane } = message;
    const { stats } = lane;
    const { kind, stage, sender, receiver, start } = view;
    if (step === tracked) {
      for (const sibling of message.group.messages) visibleMessages.add(sibling);
    }
    view.end = step;
    view.complete = completed;
    view.sent = completed ? view.bytes : bytesAt(message, step);
    if (matchOnSettlement) match(view);
    if (start === null) {
      stats.queued += step - view.ready;
    } else {
      stats.busy += step - start;
    }
    stats.sent += view.sent;
    stats[kind] += view.sent;
    stats.completed += Number(completed);
    run.sent += view.sent;
    run[kind] += view.sent;
    if (stats.remote) run.remote += view.sent;
    const to = kind === "ring" ? stage : kind === "forward" ? stage + 1 : 0;
    run.ranks[at(stage, sender)].sent += view.sent;
    run.ranks[at(to, receiver)].received += view.sent;
    emit(
      `${kind}-${completed ? "complete" : "cancel"}`,
      message.request,
      stage,
      step === tracked
        ? `${sender}→${receiver} ${stats.direction} ${view.sent}/${view.bytes} B`
        : "",
    );
  }

  function finishMessage(message: Message): void {
    message.lane.active = null;
    accountMessage(message, true);
    const { request, group, view } = message;
    group.remaining--;
    if (group.remaining > 0) return;
    if (view.kind === "feedback") {
      request.handoff = null;
      returnToken(request);
    }
    if (view.kind === "forward") {
      request.handoff = null;
      emit("forward-arrived", request, view.stage);
      ready(view.stage + 1, request);
    }
  }

  function closeCompute(stage: StageState, work: Work): void {
    const elapsed = step - work.start;
    run.stages[stage.index].compute += elapsed;
    const local = stage.local[work.part];
    for (const [rank, duration] of local.entries()) {
      const busy = Math.min(duration, elapsed);
      const stats = run.ranks[at(stage.index, rank)];
      stats.busy += busy;
      stats.wait += elapsed - busy;
    }
  }

  function closeRound(stage: StageState, work: Work, group: TransferGroup): void {
    run.stages[stage.index].collective += step - work.start;
    for (const [rank, message] of group.messages.entries()) {
      const prior = group.messages[(rank + degree - 1) % degree];
      if (message.view.complete && prior.view.complete) {
        run.ranks[at(stage.index, rank)].syncWait += step - Math.max(message.finish, prior.finish);
      }
    }
  }

  function closePart(stage: StageState, work: Work): void {
    if (work.part === "attention") {
      work.part = "ffn";
    } else if (work.layer < stage.last) {
      emit("layer-complete", work.request, stage.index, step === tracked ? String(work.layer) : "");
      work.layer++;
      work.part = "attention";
    } else {
      const request = work.request;
      stage.work = null;
      emit("layer-complete", request, stage.index, step === tracked ? String(work.layer) : "");
      emit("stage-complete", request, stage.index);
      if (stage.index < stageCount - 1) {
        promote("forward", request, step);
        request.handoff = { messages: [], remaining: 0 };
        for (const [rank, lane] of forwardLanes[stage.index].entries()) {
          offer("forward", stage.index, rank, rank, lane, request, request.handoff);
        }
      } else {
        request.row.outputs++;
        if (request.token === request.planned) {
          release(request);
          emit("handoff", request, stage.index);
        }
        if (feedbackLane === null) returnToken(request);
        else offerFeedback(request);
      }
      return;
    }
    work.group = null;
    work.start = -1;
  }

  function settleStage(stage: StageState): void {
    const work = stage.work;
    if (work === null) return;
    if (work.group !== null) {
      if (work.group.remaining !== 0) return;
      closeRound(stage, work, work.group);
      run.rounds++;
      emit("round-complete", work.request, stage.index);
      work.round++;
      if (work.round < roundCount) newRound(stage, work);
      else {
        run.collectives++;
        emit("collective-complete", work.request, stage.index);
        closePart(stage, work);
      }
      return;
    }
    const { local, duration } = stage;
    for (const [rank, cost] of local[work.part].entries()) {
      if (work.start + cost === step) {
        emit("rank-complete", work.request, stage.index, step === tracked ? String(rank) : "");
      }
    }
    if (work.start + duration[work.part] !== step) return;
    closeCompute(stage, work);
    emit("compute-complete", work.request, stage.index);
    if (degree === 1) closePart(stage, work);
    else {
      promote("collective", work.request, step);
      work.round = 0;
      newRound(stage, work);
    }
  }

  function startCompute(stage: StageState, work: Work): void {
    work.start = step;
    promote("compute", work.request, step);
    emit(
      "compute-start",
      work.request,
      stage.index,
      step === tracked ? `${work.layer} ${work.part}` : "",
    );
  }

  function unload(): void {
    resident = false;
    for (const card of cards) usage[card.global] -= card.weight;
    emit("unload");
  }

  function failedDependency(request: RequestState): string {
    const handoff = request.handoff;
    if (handoff !== null) {
      const { kind, stage } = handoff.messages[0].view;
      return `${kind} stage ${stage}, token ${request.token}: ${handoff.messages.length - handoff.remaining}/${handoff.messages.length} complete`;
    }
    for (const stage of stages) {
      const work = stage.work;
      if (work?.request === request) {
        const point = `stage ${stage.index}, token ${request.token}, layer ${work.layer}, ${work.part}`;
        if (work.group) {
          const { phase, round } = work.group.messages[0].view;
          return `${point}, ${phase} ${round}: ${degree - work.group.remaining}/${degree} complete`;
        }
        return `compute ${point}`;
      }
      if (stage.queue.includes(request))
        return `waiting for stage ${stage.index}, token ${request.token}`;
    }
    return "hybrid-offline";
  }

  function stopChain(): void {
    viable = false;
    run.landmarks.fault = step;
    emit(
      "offline",
      null,
      null,
      step === tracked
        ? faults
            .filter((fault) => fault.step === step)
            .map((fault) => `${fault.index}:${fault.node}/${fault.gpu ?? "*"}`)
            .join(", ")
        : "",
    );
    const dependencies =
      step === tracked
        ? new Map(
            requests
              .filter((request) => request.reserved)
              .map((request) => [request, failedDependency(request)]),
          )
        : null;
    for (const stage of stages) {
      const work = stage.work;
      if (work?.group) closeRound(stage, work, work.group);
      else if (work && work.start >= 0) closeCompute(stage, work);
      stage.work = null;
      stage.queue.length = 0;
    }
    const protectedMessage = ({ view, request }: Message) =>
      view.kind === "feedback" && request.token === request.planned;
    for (const lane of lanes) {
      if (lane.active && !protectedMessage(lane.active)) {
        accountMessage(lane.active, false);
        lane.active = null;
      }
      lane.queue = lane.queue.filter((message) => {
        if (protectedMessage(message)) return true;
        accountMessage(message, false);
        return false;
      });
    }
    for (const request of requests) {
      if (request.reserved)
        terminate(request, "failed", "hybrid-offline", dependencies?.get(request));
    }
    for (const request of entrance) terminate(request, "rejected", "hybrid-offline");
    entrance.length = 0;
    unload();
  }

  function offerFeedback(request: RequestState): void {
    if (feedbackLane === null) throw new Error("Multi-stage hybrid feedback has no direction");
    promote("feedback", request, step);
    request.handoff = { messages: [], remaining: 0 };
    offer("feedback", stageCount - 1, 0, 0, feedbackLane, request, request.handoff);
  }

  function admit(request: RequestState): void {
    request.admitted = true;
    request.reserved = true;
    request.row.start = step;
    occupied++;
    if (holding === 0) exposedSince = step;
    holding++;
    const admittedOrder = emit("admitted", request);
    const peakRequests = requests.filter(({ reserved }) => reserved).map(({ row }) => row.id);
    for (const rank of run.ranks) {
      usage[rank.global] += request.working[rank.global];
      if (usage[rank.global] > rank.peak) {
        rank.peak = usage[rank.global];
        rank.peakStep = step;
        rank.peakOrder = admittedOrder;
        rank.peakRequests = peakRequests;
      }
    }
    ready(0, request);
  }

  function entryShortages(request: RequestState): number[] {
    return cards.map((card, rank) =>
      Math.max(0, request.working[rank] - (card.available - usage[rank])),
    );
  }

  function snapshot(next: number | null): void {
    if (replay === undefined || tracked === undefined) return;
    for (const stage of stages) {
      for (const message of stage.work?.group?.messages ?? []) visibleMessages.add(message);
    }
    for (const request of requests) {
      for (const message of request.handoff?.messages ?? []) visibleMessages.add(message);
    }
    const messages = [...visibleMessages].sort(compareMessages).map((message) => ({
      ...message.view,
      sent: message.view.end === null ? bytesAt(message, tracked) : message.view.sent,
    }));
    replay.observation = {
      step: tracked,
      previous,
      next,
      events,
      messages,
      transfers: hybridTransfers(messages),
      active: stages.flatMap(({ index: stage, work }) =>
        work
          ? [
              {
                stage,
                request: work.request.row.id,
                token: work.request.token,
                layer: work.layer,
                part: work.part,
                start: work.start,
                phase: work.group
                  ? work.round < ranksPerRound
                    ? "reduce-scatter"
                    : "all-gather"
                  : null,
                round: work.group ? work.round % ranksPerRound : null,
              },
            ]
          : [],
      ),
      admitted: requests.filter(({ admitted }) => admitted).map(({ row }) => row.id),
      reserved: requests.filter(({ reserved }) => reserved).map(({ row }) => row.id),
      entry: entrance.map((request, index) => ({
        request: request.row.id,
        since: request.row.arrival,
        window: occupied >= window,
        shortages: entryShortages(request),
        behind: index === 0 ? null : entrance[index - 1].row.id,
      })),
      ready: stages.flatMap((stage) =>
        stage.queue
          .slice()
          .sort(compareReady)
          .map((request) => ({
            stage: stage.index,
            request: request.row.id,
            token: request.token,
            since: request.ready,
            feedback: request.returning,
          })),
      ),
      terminals: requests
        .filter(({ terminal }) => terminal)
        .map(({ row }) => ({
          request: row.id,
          status: row.status,
          step: row.end,
        })),
    };
  }

  emit("resident");
  while (true) {
    for (const kind of ["feedback", "forward", "ring"] as const) {
      for (const lane of lanes) {
        if (lane.active?.finish === step && lane.active.view.kind === kind) {
          finishMessage(lane.active);
        }
      }
    }

    for (const stage of stages) settleStage(stage);
    if (viable && step === offline) stopChain();

    while (arrivals[arrivalIndex]?.row.arrival === step) {
      const request = arrivals[arrivalIndex++];
      emit("arrival", request);
      if (!viable) terminate(request, "rejected", "hybrid-offline");
      else if (request.logical > settings.context) terminate(request, "rejected", "context");
      else if (request.row.shortages.some((bytes) => bytes > 0))
        terminate(request, "rejected", "alone-memory");
      else {
        promote("entrance", request, step);
        entrance.push(request);
        entranceDirty = true;
      }
    }

    while (entranceDirty && entrance.length > 0) {
      const request = entrance[0];
      const full = occupied >= window;
      const shortages = entryShortages(request);
      if (full || shortages.some((bytes) => bytes > 0)) {
        emit(
          "entrance-wait",
          request,
          null,
          step === tracked
            ? [
                full ? "window" : "",
                ...shortages.map((bytes, rank) => (bytes ? `${rank}:${bytes} B` : "")),
              ]
                .filter(Boolean)
                .join(", ")
            : "",
        );
        break;
      }
      entrance.shift();
      admit(request);
    }
    entranceDirty = false;

    for (const lane of lanes) {
      if (lane.queue.length === 0) continue;
      lane.queue.sort(compareMessages);
      if (!lane.active) {
        const message = lane.queue.shift();
        if (!message) throw new Error("Hybrid direction lost its pending message");
        lane.active = message;
        message.view.start = step;
        message.finish =
          step + lane.link.latency + Math.ceil(message.view.bytes / lane.link.bandwidth);
        lane.stats.queued += step - message.view.ready;
        emit(
          `${message.view.kind}-start`,
          message.request,
          message.view.stage,
          step === tracked
            ? `${message.view.sender}→${message.view.receiver} ${lane.stats.direction}`
            : "",
        );
      }
      if (lane.queue.length && run.landmarks.contention === null) run.landmarks.contention = step;
    }

    for (const stage of stages) {
      if (!stage.work && stage.queue.length) {
        stage.queue.sort(compareReady);
        const request = stage.queue.shift();
        if (!request) throw new Error("Hybrid stage lost its ready request");
        stage.work = {
          request,
          layer: stage.first,
          part: "attention",
          start: -1,
          round: 0,
          group: null,
        };
        emit("stage-start", request, stage.index);
      }
      const work = stage.work;
      if (work?.start === -1) startCompute(stage, work);
    }

    if (unresolved === 0) {
      if (resident) unload();
      if (step === tracked) snapshot(null);
      run.end = step;
      break;
    }
    if (!matchOnSettlement && replay?.match !== undefined) return run;

    let next = Math.min(
      arrivals[arrivalIndex]?.row.arrival ?? Infinity,
      viable && offline > step ? offline : Infinity,
    );
    for (const lane of lanes) {
      if (lane.active) next = Math.min(next, lane.active.finish);
    }
    for (const stage of stages) {
      const work = stage.work;
      if (!work || work.group) continue;
      for (const cost of stage.local[work.part]) {
        const end = work.start + cost;
        if (end > step) next = Math.min(next, end);
      }
    }
    if (!Number.isSafeInteger(next) || next <= step || next > plan.bound) {
      throw new Error(
        `Hybrid ${plan.column} cannot progress after step ${step}: ${unresolved} requests pending, next ${next}`,
      );
    }
    if (tracked !== undefined && tracked < next) {
      if (tracked > step) previous = step;
      snapshot(next);
      return run;
    }
    previous = step;
    step = next;
    order = 0;
    yield;
  }

  for (const stage of run.stages) stage.busy = stage.compute + stage.collective;
  if (occupied !== 0 || holding !== 0 || usage.some((bytes) => bytes !== 0)) {
    throw new Error(`Hybrid ${plan.column} finished without releasing its resources`);
  }
  return run;
}

function finish(iterator: Generator<void, HybridRun>): HybridRun {
  for (let result = iterator.next(); ; result = iterator.next()) {
    if (result.done) return result.value;
  }
}

function combine(source: HybridSource, runs: HybridRun[]): HybridComparison {
  const first = Math.min(...source.settings.requests.map(({ arrivalStep }) => arrivalStep));
  const total = source.settings.requests.reduce((sum, row) => sum + row.outputTokens, 0);
  const [serial, pipeline] = runs;
  const numerator = (serial.lastDelivery ?? first) - first;
  const denominator = (pipeline.lastDelivery ?? first) - first;
  const valid =
    serial.deliveredTokens === total &&
    pipeline.deliveredTokens === total &&
    numerator > 0 &&
    denominator > 0;
  return { source, runs, speedup: valid ? numerator / denominator : null };
}

export function compareHybrid(raw: HybridSource): HybridComparison {
  const source = readHybridSource(raw);
  return combine(
    source,
    hybridPlans(source).map((plan) => finish(simulate(source, plan))),
  );
}

export async function compareHybridAsync(
  raw: HybridSource,
  cancelled: () => boolean,
): Promise<HybridComparison | null> {
  if (cancelled()) return null;
  const source = readHybridSource(raw);
  const runs: HybridRun[] = [];
  for (const plan of hybridPlans(source)) {
    const iterator = simulate(source, plan);
    let result = iterator.next();
    while (!result.done) {
      for (let event = 0; event < 2048 && !result.done; event++) result = iterator.next();
      if (!result.done) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (cancelled()) return null;
    }
    runs.push(result.value);
  }
  return cancelled() ? null : combine(source, runs);
}

function replayHybrid(comparison: HybridComparison, column: HybridColumn, replay: Replay): Replay {
  const run = comparison.runs.find(({ plan }) => plan.column === column);
  if (run === undefined || run.end === null)
    throw new RangeError(`Hybrid column ${column} has no simulation timeline`);
  if (
    replay.step !== undefined &&
    (!Number.isSafeInteger(replay.step) || replay.step < 0 || replay.step > run.end)
  ) {
    throw new RangeError(`Hybrid step must be an integer between 0 and ${run.end}`);
  }
  finish(simulate(comparison.source, run.plan, replay));
  return replay;
}

export function observeHybrid(
  comparison: HybridComparison,
  column: HybridColumn,
  step: number,
): HybridObservation {
  const { observation } = replayHybrid(comparison, column, { step });
  if (!observation) throw new Error(`Missing hybrid observation for ${column} at step ${step}`);
  return observation;
}

export function locateHybrid(
  comparison: HybridComparison,
  column: HybridColumn,
  point: Partial<HybridMessage>,
): number | null {
  const run = comparison.runs.find(({ plan }) => plan.column === column);
  if (run?.end == null) return null;
  return replayHybrid(comparison, column, { point }).match ?? null;
}
