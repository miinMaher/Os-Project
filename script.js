/* ==========================================================================
   Online Order Fulfillment Scheduler · Infinity OS Simulation Engine
   Compares FCFS, SJF Non-Preemptive, and SJF Preemptive (SRTF) side-by-side
   with a synced simulation timer, scrollable SVG comparison graphs,
   hover/tap tooltips, click-to-jump table navigation, Gantt timelines,
   and floating-point clamping to eliminate "-0.00s".
   ========================================================================== */

(() => {
  "use strict";

  // Floating-point tolerance for exact finish-time boundaries and ties
  const EPSILON = 1e-8;
  const ALGO_KEYS = ["fcfs", "sjfNp", "sjfP"];

  // Display names and brand colors for each scheduling engine
  const ALGO_META = {
    fcfs:  { name: "FCFS", short: "FCFS", color: "#2563eb" },
    sjfNp: { name: "SJF Non-Preemptive", short: "SJF-NP", color: "#0f172a" },
    sjfP:  { name: "SJF Preemptive (SRTF)", short: "SJF-P", color: "#16a34a" }
  };

  // Ring geometry and colors matching the SVG circles in Performance (WT)
  const RING_CONFIG = {
    fcfs:  { id: "ringInner", circ: 302, color: "#1d4ed8", bgTint: "#eff6ff", textTint: "#1e40af" },
    sjfNp: { id: "ringOuter", circ: 553, color: "#f59e0b", bgTint: "#fef3c7", textTint: "#92400e" },
    sjfP:  { id: "ringMid",   circ: 427, color: "#10b981", bgTint: "#dcfce7", textTint: "#166534" }
  };

  // Line, dot, and micro-offset styles so overlapping series stay visible
  const CHART_SERIES_STYLE = {
    fcfs:  { color: "#2563eb", strokeWidth: 2.4, dash: "",    radius: 4.2, yOffset: -2.4 },
    sjfNp: { color: "#0f172a", strokeWidth: 3.2, dash: "",    radius: 5,   yOffset: 0 },
    sjfP:  { color: "#16a34a", strokeWidth: 2.2, dash: "5,3", radius: 3.6, yOffset: 2.4 }
  };

  /**
   * Creates a clean scheduler engine state object for a single algorithm mode.
   * @param {"fcfs"|"sjfNp"|"sjfP"} mode
   */
  function createEngine(mode) {
    return { mode, orders: [], waiting: [], current: null, segments: [] };
  }

  // Centralized application state (live wall-clock timer is decoupled from order completion)
  const state = {
    time: 0,
    elapsedWallMs: 0,
    lastWallStamp: null,
    liveTimerState: "idle", // "idle" | "running" | "paused"
    status: "idle",         // "idle" | "running" | "paused" | "completed"
    speed: 1,
    nextId: 1,
    sequence: 0,
    lastFrame: null,
    timer: null,
    hasStarted: false,
    activeTab: "fcfs",
    orderRegistry: [],
    engines: {
      fcfs: createEngine("fcfs"),
      sjfNp: createEngine("sjfNp"),
      sjfP: createEngine("sjfP")
    }
  };

  // Cached chart geometry, render signatures, hover state, and table jump-highlight state
  const chartMeta = { wtChart: null, tatChart: null };
  const chartRenderCache = { wtChart: "", tatChart: "" };
  let hoveredPoint = null;     // { chartId, metricKey, orderId, algoKey }
  let highlightedOrder = null; // { algoKey, orderId, metricKey, expiresAt }
  let highlightTimer = null;

  /** Shorthand DOM element lookup by ID. */
  const $ = (id) => document.getElementById(id);

  /**
   * Formats a number to 2 decimal places while normalizing tiny values to "0.00"
   * so floating-point precision artifacts never display as "-0.00".
   */
  const fmt = (v) => {
    const num = Number(v);
    if (!Number.isFinite(num) || Math.abs(num) < 0.005) return "0.00";
    return num.toFixed(2);
  };

  const statusLabel = {
    waiting: "Waiting",
    preparing: "Packing",
    completed: "Completed"
  };

  /**
   * Formats elapsed milliseconds as MM:SS.cc using rounded integer centiseconds
   * so it matches fmt() rounding without showing a transient "00:60.00" rollover.
   */
  function formatLiveTimer(ms) {
    const totalCs = Math.round(Math.max(0, ms) / 10);
    const mins = Math.floor(totalCs / 6000);
    const secs = Math.floor((totalCs % 6000) / 100);
    const cs = totalCs % 100;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(cs).padStart(2, "0")}`;
  }

  /** Creates a single order record inside an engine. */
  function makeOrder(id, arrivalTime, preparationTime, sequence) {
    return {
      id,
      arrivalTime,
      preparationTime,
      remainingTime: preparationTime,
      startTime: null,
      finishTime: null,
      waitingTime: null,
      turnaroundTime: null,
      status: "waiting",
      sequence
    };
  }

  /** Generates sequential serialized order IDs (#001, #002, ...). */
  function generateId() {
    let id;
    do {
      id = `#${String(state.nextId++).padStart(3, "0")}`;
    } while (state.orderRegistry.some(o => o.id === id));
    return id;
  }

  /** Clones and appends a new order to all three scheduling engines simultaneously. */
  function addOrderToAll(preparationTime, id = null, arrivalTime = state.time) {
    const orderId = id || generateId();
    const seq = state.sequence++;
    state.orderRegistry.push({ id: orderId, arrivalTime, preparationTime, sequence: seq });
    Object.values(state.engines).forEach(engine => {
      const order = makeOrder(orderId, arrivalTime, preparationTime, seq);
      engine.orders.push(order);
      engine.waiting.push(order);
    });
    return orderId;
  }

  /* ------------------------------------------------------------------------
     Scheduling Engine Core (FCFS, SJF-NP, SJF-P / SRTF)
     ------------------------------------------------------------------------ */

  /** Sorts an engine's waiting queue according to its scheduling policy. */
  function sortReadyQueue(engine) {
    if (engine.mode === "fcfs") {
      engine.waiting.sort((a, b) => a.arrivalTime - b.arrivalTime || a.sequence - b.sequence);
    } else if (engine.mode === "sjfNp") {
      engine.waiting.sort(
        (a, b) => a.preparationTime - b.preparationTime || a.arrivalTime - b.arrivalTime || a.sequence - b.sequence
      );
    } else {
      engine.waiting.sort(
        (a, b) => a.remainingTime - b.remainingTime || a.arrivalTime - b.arrivalTime || a.sequence - b.sequence
      );
    }
  }

  /** Finalizes the end timestamp on an engine's active Gantt segment. */
  function closeActiveSegment(engine, endTime) {
    const seg = engine.segments[engine.segments.length - 1];
    if (seg && seg.active) {
      seg.end = endTime;
      seg.active = false;
    }
  }

  /**
   * Appends or resumes a Gantt execution segment for an order.
   * Closes any active preceding segment (such as an IDLE bar created after starting empty).
   */
  function pushOrderSegment(engine, order, startTime) {
    const last = engine.segments[engine.segments.length - 1];
    if (last && last.type === "order" && last.order === order && Math.abs(last.end - startTime) < EPSILON) {
      last.active = true;
      return;
    }
    if (last && last.active) {
      closeActiveSegment(engine, startTime);
      // Drop a zero-length IDLE segment if the first order arrives immediately at t = 0.00s
      if (last.type === "idle" && last.end - last.start <= EPSILON) {
        engine.segments.pop();
      }
    }
    engine.segments.push({ type: "order", id: order.id, start: startTime, end: startTime, order, active: true });
  }

  /** Selects the next order to run and handles preemption for SJF-P (SRTF). */
  function chooseNextOrder(engine) {
    if (engine.mode === "sjfP" && engine.current && engine.waiting.length) {
      sortReadyQueue(engine);
      const best = engine.waiting[0];
      // Preempt only when a waiting order has strictly shorter remaining time
      if (best.remainingTime < engine.current.remainingTime - EPSILON) {
        const preempted = engine.current;
        preempted.status = "waiting";
        closeActiveSegment(engine, state.time);
        engine.waiting.shift();
        engine.waiting.push(preempted);
        best.status = "preparing";
        if (best.startTime === null) best.startTime = state.time;
        engine.current = best;
        pushOrderSegment(engine, best, state.time);
      }
      return;
    }

    if (engine.current || !engine.waiting.length) return;
    sortReadyQueue(engine);
    const next = engine.waiting.shift();
    next.status = "preparing";
    if (next.startTime === null) next.startTime = state.time;
    engine.current = next;
    pushOrderSegment(engine, next, state.time);
  }

  /**
   * Marks an order complete and calculates Turnaround Time and Waiting Time.
   * Clamps tiny negative floating-point remainders to exact 0.
   */
  function finishCurrentOrder(engine, finishTime) {
    const order = engine.current;
    if (!order) return;
    order.remainingTime = 0;
    order.finishTime = finishTime;

    const rawTat = order.finishTime - order.arrivalTime;
    order.turnaroundTime = rawTat < EPSILON ? 0 : rawTat;

    const rawWt = order.turnaroundTime - order.preparationTime;
    order.waitingTime = rawWt < EPSILON ? 0 : rawWt;

    order.status = "completed";
    closeActiveSegment(engine, finishTime);
    engine.current = null;
  }

  /** Returns true only when at least one order exists and all orders have finished. */
  function allDone() {
    return Object.values(state.engines).every(e => !e.current && !e.waiting.length) && state.orderRegistry.length > 0;
  }

  /** Advances a single engine's active order or IDLE bar across dt seconds. */
  function advanceEngine(engine, dt, startTime, endTime) {
    if (engine.current) {
      engine.current.remainingTime = Math.max(0, engine.current.remainingTime - dt);
      const seg = engine.segments[engine.segments.length - 1];
      if (seg) seg.end = endTime;
      if (engine.current.remainingTime <= EPSILON) finishCurrentOrder(engine, endTime);
    } else if (dt > EPSILON) {
      const prev = engine.segments[engine.segments.length - 1];
      if (prev && prev.type === "idle" && Math.abs(prev.end - startTime) < EPSILON) {
        prev.end = endTime;
      } else {
        engine.segments.push({ type: "idle", start: startTime, end: endTime, active: true });
      }
    }
  }

  /** Advances simulation time up to targetTime, snapping exactly to order finish boundaries. */
  function advanceTo(targetTime) {
    let guard = 0;
    while (state.time < targetTime - EPSILON && guard++ < 50000) {
      Object.values(state.engines).forEach(chooseNextOrder);
      if (allDone()) {
        state.status = "completed";
        // Keep advancing simulation time and IDLE segments while the live timer is still running
        const dtIdle = targetTime - state.time;
        if (dtIdle > EPSILON) {
          const startT = state.time;
          Object.values(state.engines).forEach(e => advanceEngine(e, dtIdle, startT, targetTime));
          state.time = targetTime;
        }
        break;
      }

      let nextFinish = Infinity;
      Object.values(state.engines).forEach(e => {
        if (e.current) nextFinish = Math.min(nextFinish, state.time + e.current.remainingTime);
      });

      const boundary = Math.min(targetTime, nextFinish);
      const dt = boundary - state.time;
      if (dt > EPSILON) {
        const startT = state.time;
        Object.values(state.engines).forEach(e => advanceEngine(e, dt, startT, boundary));
        state.time = boundary;
      } else {
        Object.values(state.engines).forEach(e => {
          if (e.current && e.current.remainingTime <= EPSILON) finishCurrentOrder(e, state.time);
        });
        Object.values(state.engines).forEach(chooseNextOrder);
        if (nextFinish > state.time + EPSILON) break;
      }
    }
    Object.values(state.engines).forEach(chooseNextOrder);
    if (allDone()) state.status = "completed";
  }

  /* ------------------------------------------------------------------------
     Independent Live Wall-Clock Timer & Playback Controls
     ------------------------------------------------------------------------ */

  /** Advances both the live wall-clock timer and simulation clock (including IDLE gaps) to timestamp. */
  function syncClock(timestamp) {
    if (state.liveTimerState !== "running") return;
    if (state.lastFrame === null) state.lastFrame = timestamp;
    if (state.lastWallStamp === null) state.lastWallStamp = timestamp;

    const wallDelta = Math.max(0, timestamp - state.lastWallStamp);
    state.elapsedWallMs += wallDelta;
    state.lastWallStamp = timestamp;

    const elapsedSec = Math.max(0, (timestamp - state.lastFrame) / 1000);
    state.lastFrame = timestamp;

    advanceTo(state.time + elapsedSec * state.speed);
  }

  /** Periodic 40ms tick; live timer and IDLE bars continue until Pause or Reset even after orders finish. */
  function tick(timestamp) {
    try {
      if (state.liveTimerState !== "running") return;
      const prevStatus = state.status;
      syncClock(timestamp);

      // Run a full render on active runs or completion transitions; otherwise update clock and Gantt bars only
      if (prevStatus !== "completed" || state.status !== "completed") {
        render();
      } else {
        renderStatus();
        renderGantt("fcfs", "ganttFcfs", "axisFcfs");
        renderGantt("sjfNp", "ganttSjfNp", "axisSjfNp");
        renderGantt("sjfP", "ganttSjfP", "axisSjfP");
      }
    } catch (err) {
      console.error("Simulation tick error:", err);
      stopTimer();
      state.liveTimerState = "paused";
      if (state.status === "running") state.status = "paused";
      setMessage("An unexpected error paused the simulation. Check console for details.", "error");
      renderStatus();
    }
  }

  function startTimer() {
    stopTimer();
    const now = performance.now();
    state.lastFrame = now;
    state.lastWallStamp = now;
    state.timer = setInterval(() => tick(performance.now()), 40);
  }

  function stopTimer() {
    if (state.timer !== null) clearInterval(state.timer);
    state.timer = null;
    state.lastFrame = null;
    state.lastWallStamp = null;
  }

  /** Starts the simulation even when no orders have been placed yet (runs in IDLE). */
  function startSimulation() {
    if (state.liveTimerState !== "idle") return;
    state.hasStarted = true;
    state.status = "running";
    state.liveTimerState = "running";
    if (!state.orderRegistry.length) {
      setMessage("Simulation started with no orders yet. Stations are idle until you place an order.", "success");
      // Show an immediate IDLE timeline segment instead of waiting for the first 40ms tick
      Object.values(state.engines).forEach(engine => {
        if (!engine.segments.length) {
          engine.segments.push({ type: "idle", start: state.time, end: state.time, active: true });
        }
      });
    }
    Object.values(state.engines).forEach(chooseNextOrder);
    startTimer();
    render();
  }

  function pauseSimulation() {
    if (state.liveTimerState !== "running") return;
    syncClock(performance.now());
    stopTimer();
    state.liveTimerState = "paused";
    if (state.status === "running") state.status = "paused";
    render();
  }

  function resumeSimulation() {
    if (state.liveTimerState !== "paused") return;
    state.liveTimerState = "running";
    if (state.status === "paused") state.status = "running";
    startTimer();
    render();
  }

  function resetSimulation() {
    stopTimer();
    hideChartTooltip();
    clearOrderHighlight();
    state.time = 0;
    state.elapsedWallMs = 0;
    state.liveTimerState = "idle";
    state.status = "idle";
    state.nextId = 1;
    state.sequence = 0;
    state.hasStarted = false;
    state.orderRegistry = [];
    state.engines = {
      fcfs: createEngine("fcfs"),
      sjfNp: createEngine("sjfNp"),
      sjfP: createEngine("sjfP")
    };
    chartMeta.wtChart = null;
    chartMeta.tatChart = null;
    chartRenderCache.wtChart = "";
    chartRenderCache.tatChart = "";
    const input = $("prepTime");
    if (input) input.value = "";
    setMessage("Simulation reset. Order ID serialization starts fresh at #001.", "success");
    render();
  }

  /* ------------------------------------------------------------------------
     Helpers & Metrics Aggregation
     ------------------------------------------------------------------------ */

  function setMessage(msg, type = "") {
    const el = $("formMessage");
    if (!el) return;
    el.textContent = msg;
    el.className = `form-msg ${type}`;
  }

  function escapeHtml(v) {
    return String(v).replace(/[&<>"']/g, c => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[c]);
  }

  function getAverages(engine) {
    const done = engine.orders.filter(o => o.status === "completed");
    if (!done.length) return { avgWt: null, avgTat: null, count: 0 };
    return {
      avgWt: done.reduce((s, o) => s + o.waitingTime, 0) / done.length,
      avgTat: done.reduce((s, o) => s + o.turnaroundTime, 0) / done.length,
      count: done.length
    };
  }

  /* ------------------------------------------------------------------------
     Status, Performance Rings & Comparison Charts
     ------------------------------------------------------------------------ */

  /** Renders simulation status pill, synced simulation clock, and control button states. */
  function renderStatus() {
    const label = state.status[0].toUpperCase() + state.status.slice(1);
    $("simulationStatus").textContent = label;
    $("statusDot").className = `status-dot ${state.status}`;

    const timerRunning = state.liveTimerState === "running";
    const timerPaused = state.liveTimerState === "paused";
    const waitingForFirstOrder = !state.orderRegistry.length;

    // Drive primary timer from state.time so it matches processing, arrival/finish times, and Gantt axis at every speed
    $("clockValue").textContent = formatLiveTimer(state.time * 1000);
    $("timerStateTag").textContent = `SIMULATION TIMER (${state.liveTimerState.toUpperCase()})`;
    $("timerDot").className = `live-dot ${timerRunning ? "active" : ""}`;
    $("timerFootStatus").textContent =
      timerRunning && state.status === "completed" ? "Timer Running · Orders Done" :
      timerPaused && state.status === "completed" ? "Timer Paused · Orders Done" :
      timerRunning && waitingForFirstOrder ? "Running · Waiting for Orders" :
      timerPaused && waitingForFirstOrder ? "Paused · No Orders Yet" :
      timerRunning ? "Execution Active" :
      timerPaused ? "Execution Paused" :
      "Execution Idle";

    // Match speed badge to #speedSelect and show real wall-clock time whenever speed has diverged from 1×
    const speedSelect = $("speedSelect");
    const selectedOption = speedSelect && speedSelect.selectedIndex >= 0
      ? speedSelect.options[speedSelect.selectedIndex]
      : null;
    const speedText = selectedOption
      ? selectedOption.textContent.trim()
      : `${state.speed}×`;
    const showWallTime = state.speed !== 1 || Math.abs(state.elapsedWallMs - state.time * 1000) >= 50;
    $("timerSpeedBadge").textContent = showWallTime
      ? `${speedText} · Real ${formatLiveTimer(state.elapsedWallMs)}`
      : speedText;

    $("startBtn").disabled = timerRunning || timerPaused;
    $("pauseBtn").disabled = !timerRunning;
    $("resumeBtn").disabled = !timerPaused;
  }

  /** Renders Performance (WT) concentric rings, winner badge, and ranked comparison leaderboard. */
  function renderRing(avgs) {
    const setRingState = (cfg, pct, mode) => {
      const el = $(cfg.id);
      const clamped = Math.max(0, Math.min(1, pct));
      el.style.strokeDashoffset = String(cfg.circ * (1 - clamped));
      el.classList.toggle("ring-dim", mode === "dim");
      el.classList.toggle("ring-winner", mode === "winner");
    };

    const bestBadge = $("perfBestBadge");
    const centerWinner = $("perfWinner");
    const legend = $("ringLegend");

    const valid = ALGO_KEYS
      .filter(k => avgs[k].avgWt !== null)
      .map(k => ({ key: k, avgWt: avgs[k].avgWt, count: avgs[k].count }));

    if (!valid.length) {
      ALGO_KEYS.forEach(k => setRingState(RING_CONFIG[k], 0, "normal"));
      $("perfPercent").textContent = "—";
      $("perfSub").textContent = "No data";
      bestBadge.className = "best-pill hidden";
      bestBadge.textContent = "";
      centerWinner.className = "ring-winner-tag hidden";
      centerWinner.textContent = "";

      legend.innerHTML = ALGO_KEYS.map(k => `
        <div class="ring-item">
          <div class="ring-item-top">
            <div class="ring-item-left">
              <span class="ring-rank">—</span>
              <span class="ring-dot" style="background:${RING_CONFIG[k].color}"></span>
              <span>${ALGO_META[k].short}</span>
            </div>
            <div class="ring-item-right">
              <span class="ring-item-pct">—</span>
              <span class="ring-item-wt">No data</span>
            </div>
          </div>
          <div class="ring-mini-bar"><i style="width:0%;background:${RING_CONFIG[k].color}"></i></div>
        </div>
      `).join("");
      return;
    }

    const maxWt = Math.max(1, ...valid.map(v => v.avgWt));
    const scoreOf = (avgWt) => (avgWt === null ? 0 : Math.max(0.12, 1 - avgWt / (maxWt * 1.25)));

    // Rank completed algorithms from lowest (best) average waiting time to highest
    const ranked = ALGO_KEYS.map(k => ({
      key: k,
      avgWt: avgs[k].avgWt,
      pct: avgs[k].avgWt === null ? 0 : scoreOf(avgs[k].avgWt)
    })).sort((a, b) => {
      if (a.avgWt === null && b.avgWt === null) return 0;
      if (a.avgWt === null) return 1;
      if (b.avgWt === null) return -1;
      return a.avgWt - b.avgWt;
    });

    const minWt = ranked[0].avgWt;
    const winners = ranked.filter(r => r.avgWt !== null && Math.abs(r.avgWt - minWt) < 1e-6);
    const isTie = winners.length > 1;
    const winnerKeys = new Set(winners.map(w => w.key));

    // Standard competition ranking (e.g., #1, #1, #3 for ties)
    let currentRank = 1;
    ranked.forEach((item, idx) => {
      if (item.avgWt === null) {
        item.rank = "—";
        return;
      }
      if (idx > 0 && ranked[idx - 1].avgWt !== null && Math.abs(item.avgWt - ranked[idx - 1].avgWt) >= 1e-6) {
        currentRank = idx + 1;
      }
      item.rank = `#${currentRank}`;
    });

    // Update SVG ring stroke progress and spotlight the winner ring(s)
    ranked.forEach(item => {
      const cfg = RING_CONFIG[item.key];
      const mode = item.avgWt === null ? "dim" : (winnerKeys.has(item.key) ? "winner" : "dim");
      setRingState(cfg, item.pct, mode);
    });

    const bestPct = Math.round(ranked[0].pct * 100);
    $("perfPercent").textContent = `${bestPct}%`;
    $("perfSub").textContent = "Wait Efficiency";

    // Header winner pill
    bestBadge.textContent = isTie
      ? `★ Tie: ${winners.map(w => ALGO_META[w.key].short).join(" / ")} (${fmt(minWt)}s)`
      : `★ Best: ${ALGO_META[winners[0].key].short} (${fmt(minWt)}s)`;
    bestBadge.className = "best-pill";

    // Center ring winner tag
    if (isTie) {
      centerWinner.textContent = `★ Tie (${winners.length})`;
      centerWinner.style.background = "#dcfce7";
      centerWinner.style.color = "#166534";
    } else {
      const winKey = winners[0].key;
      centerWinner.textContent = `★ ${ALGO_META[winKey].short}`;
      centerWinner.style.background = RING_CONFIG[winKey].bgTint;
      centerWinner.style.color = RING_CONFIG[winKey].textTint;
    }
    centerWinner.className = "ring-winner-tag";

    // Ranked comparison leaderboard rows
    legend.innerHTML = ranked.map(item => {
      const cfg = RING_CONFIG[item.key];
      const isWin = winnerKeys.has(item.key);
      const pctInt = item.avgWt === null ? 0 : Math.round(item.pct * 100);
      const tag = isWin ? `<span class="ring-best-tag">${isTie ? "★ Tie" : "★ Best"}</span>` : "";
      return `
        <div class="ring-item${isWin ? " is-best" : ""}">
          <div class="ring-item-top">
            <div class="ring-item-left">
              <span class="ring-rank">${item.rank}</span>
              <span class="ring-dot" style="background:${cfg.color}"></span>
              <span>${ALGO_META[item.key].short}</span>
              ${tag}
            </div>
            <div class="ring-item-right">
              <span class="ring-item-pct">${item.avgWt === null ? "—" : `${pctInt}%`}</span>
              <span class="ring-item-wt">${item.avgWt === null ? "Pending" : `${fmt(item.avgWt)}s Avg WT`}</span>
            </div>
          </div>
          <div class="ring-mini-bar"><i style="width:${pctInt}%;background:${cfg.color}"></i></div>
        </div>
      `;
    }).join("");
  }

  /** Builds a horizontally scrollable SVG line chart with a pinned Y-axis and tooltip metadata. */
  function buildLineChartSVG(metricKey, containerId, container) {
    const labels = state.orderRegistry.map(o => o.id);
    const series = ALGO_KEYS.map(key => {
      const eng = state.engines[key];
      const points = labels.map((id, idx) => {
        const o = eng.orders.find(x => x.id === id);
        return { idx, id, val: o && o.status === "completed" ? o[metricKey] : null };
      });
      return { key, ...CHART_SERIES_STYLE[key], name: ALGO_META[key].short, points };
    });

    const allVals = series.flatMap(s => s.points.filter(p => p.val !== null).map(p => p.val));
    if (!allVals.length) {
      chartMeta[containerId] = null;
      return { html: '<div class="empty-box">Waiting for completed orders...</div>', sig: "empty" };
    }

    const H = 240;
    const padT = 20;
    const padB = 34;
    const yAxisW = 48;
    const padL = 22;
    const padR = 26;
    const plotH = H - padT - padB;
    const availableW = Math.max(320, Math.floor((container.clientWidth || 640) - yAxisW));
    const step = 54; // Minimum horizontal spacing per order prevents shrinking
    const minPlotW = Math.max(1, labels.length - 1) * step;
    const W = Math.max(availableW, padL + padR + minPlotW);
    const plotW = W - padL - padR;
    const maxVal = Math.max(1, ...allVals) * 1.15;

    const xOf = (i) => (labels.length <= 1 ? padL + plotW / 2 : padL + (i / (labels.length - 1)) * plotW);
    const yOf = (v, off = 0) => padT + plotH - (v / maxVal) * plotH + off;
    const fmtTick = (v) => (v >= 10 || Math.abs(v - Math.round(v)) < 0.05 ? v.toFixed(0) : v.toFixed(1));

    // Render signature skips unnecessary DOM rebuilds when no plotted values or width changed
    const sig = `${W}|${labels.join(",")}|` + series
      .map(s => s.points.map(p => (p.val === null ? "" : p.val.toFixed(3))).join(","))
      .join(";");

    let yAxisTicks = "";
    let grid = "";
    for (let t = 0; t <= 3; t++) {
      const v = (maxVal / 3) * t;
      const y = yOf(v);
      yAxisTicks += `<text x="${yAxisW - 8}" y="${y + 3}" text-anchor="end" font-size="10" fill="#64748b">${fmtTick(v)}</text>`;
      grid += `<line x1="0" y1="${y}" x2="${W - padR}" y2="${y}" stroke="#e2e8f0" stroke-dasharray="3,3"/>`;
    }

    const yAxisSvg = `<svg class="chart-yaxis" width="${yAxisW}" height="${H}" viewBox="0 0 ${yAxisW} ${H}" xmlns="http://www.w3.org/2000/svg">${yAxisTicks}<line x1="${yAxisW - 1}" y1="${padT}" x2="${yAxisW - 1}" y2="${H - padB}" stroke="#94a3b8"/></svg>`;

    const xLabels = labels.map((id, i) =>
      `<text data-order-label="${escapeHtml(id)}" x="${xOf(i)}" y="${H - 12}" text-anchor="middle" font-size="10" font-weight="700" fill="#334155">${escapeHtml(id)}</text>`
    ).join("");

    // Collect interactive point coordinates for nearest-point hover/tap/click detection
    const interactivePoints = [];
    const valuesByOrder = {};
    labels.forEach(id => {
      valuesByOrder[id] = {};
    });

    const lines = series.map(s => {
      const valid = s.points.filter(p => p.val !== null);
      if (!valid.length) return "";
      const pts = valid.map(p => {
        const overlap = series.filter(
          o => o.points[p.idx] && o.points[p.idx].val !== null && Math.abs(o.points[p.idx].val - p.val) < 0.01
        ).length > 1;
        return `${xOf(p.idx)},${yOf(p.val, overlap ? s.yOffset : 0)}`;
      }).join(" ");
      const dots = valid.map(p => {
        const overlap = series.filter(
          o => o.points[p.idx] && o.points[p.idx].val !== null && Math.abs(o.points[p.idx].val - p.val) < 0.01
        ).length > 1;
        const cx = xOf(p.idx);
        const cy = yOf(p.val, overlap ? s.yOffset : 0);
        valuesByOrder[p.id][s.key] = p.val;
        interactivePoints.push({
          orderId: p.id,
          algoKey: s.key,
          algoShort: ALGO_META[s.key].short,
          algoName: ALGO_META[s.key].name,
          color: s.color,
          baseRadius: s.radius,
          val: p.val,
          x: cx,
          y: cy
        });
        return `<circle class="chart-dot" data-order="${escapeHtml(p.id)}" data-algo="${s.key}" cx="${cx}" cy="${cy}" r="${s.radius}" fill="${s.color}" stroke="#fff" stroke-width="1.2"/>`;
      }).join("");
      const dash = s.dash ? `stroke-dasharray="${s.dash}"` : "";
      return `<polyline fill="none" stroke="${s.color}" stroke-width="${s.strokeWidth}" ${dash} stroke-linejoin="round" points="${pts}"/>${dots}`;
    }).join("");

    const plotSvg = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" style="width:${W}px;height:${H}px" xmlns="http://www.w3.org/2000/svg">${grid}<line x1="0" y1="${H - padB}" x2="${W}" y2="${H - padB}" stroke="#94a3b8"/><line class="chart-guide" x1="0" y1="${padT}" x2="0" y2="${H - padB}" stroke="#94a3b8" stroke-width="1.2" stroke-dasharray="3,3" visibility="hidden"/><circle class="chart-halo" cx="0" cy="0" r="10" fill="#2563eb" fill-opacity="0.18" stroke="#2563eb" stroke-width="1.5" visibility="hidden"/>${xLabels}${lines}</svg>`;

    chartMeta[containerId] = {
      W,
      H,
      padT,
      padB,
      metricKey,
      metricShort: metricKey === "waitingTime" ? "WT" : "TAT",
      metricFull: metricKey === "waitingTime" ? "Waiting Time" : "Turnaround Time",
      points: interactivePoints,
      valuesByOrder
    };

    return {
      html: `<div class="chart-scroll-layout">${yAxisSvg}<div class="svg-box">${plotSvg}</div></div>`,
      sig
    };
  }

  /** Renders a chart container only when its data or width changes, preserving horizontal scroll. */
  function renderChartPanel(containerId, metricKey) {
    const container = $(containerId);
    const { html, sig } = buildLineChartSVG(metricKey, containerId, container);
    if (sig === chartRenderCache[containerId]) return;

    const prevScroller = container.querySelector(".svg-box");
    const prevScrollLeft = prevScroller ? prevScroller.scrollLeft : 0;
    const wasAtRight = prevScroller
      ? prevScroller.scrollWidth - prevScroller.clientWidth - prevScroller.scrollLeft < 24
      : false;

    chartRenderCache[containerId] = sig;
    container.innerHTML = html;

    const nextScroller = container.querySelector(".svg-box");
    if (nextScroller) {
      nextScroller.scrollLeft = wasAtRight ? nextScroller.scrollWidth : prevScrollLeft;
    }

    // Re-sync active hover highlight if the hovered chart updated mid-hover
    if (hoveredPoint && hoveredPoint.chartId === containerId) {
      const meta = chartMeta[containerId];
      const match = meta && meta.points.find(p => p.orderId === hoveredPoint.orderId && p.algoKey === hoveredPoint.algoKey);
      if (match) {
        applyChartHighlight(containerId, match);
        renderTooltipContent(meta, match);
        positionTooltipAtPoint(containerId, match);
      } else {
        hideChartTooltip();
      }
    }
  }

  /* ------------------------------------------------------------------------
     Interactive Chart Tooltips & Click-to-Jump Navigation
     ------------------------------------------------------------------------ */

  /** Highlights the hovered dot, vertical guide line, halo, and X-axis Order ID label. */
  function applyChartHighlight(chartId, point) {
    const container = $(chartId);
    if (!container) return;
    const svg = container.querySelector(".svg-box svg");
    if (!svg) return;

    const guide = svg.querySelector(".chart-guide");
    const halo = svg.querySelector(".chart-halo");
    if (guide) {
      guide.setAttribute("x1", point.x);
      guide.setAttribute("x2", point.x);
      guide.setAttribute("visibility", "visible");
    }
    if (halo) {
      halo.setAttribute("cx", point.x);
      halo.setAttribute("cy", point.y);
      halo.setAttribute("fill", point.color);
      halo.setAttribute("stroke", point.color);
      halo.setAttribute("visibility", "visible");
    }

    svg.querySelectorAll(".chart-dot").forEach(dot => {
      const isMatch = dot.dataset.order === point.orderId && dot.dataset.algo === point.algoKey;
      dot.classList.toggle("is-active", isMatch);
      const baseR = CHART_SERIES_STYLE[dot.dataset.algo]?.radius || 4;
      dot.setAttribute("r", String(isMatch ? baseR + 2.2 : baseR));
    });

    svg.querySelectorAll("text[data-order-label]").forEach(txt => {
      const active = txt.dataset.orderLabel === point.orderId;
      txt.setAttribute("fill", active ? "#2563eb" : "#334155");
      txt.setAttribute("font-size", active ? "11" : "10");
    });
  }

  /** Clears visual highlight elements and restores the default cursor on a chart SVG. */
  function clearChartHighlight(chartId) {
    const container = $(chartId);
    if (!container) return;
    const svg = container.querySelector(".svg-box svg");
    if (!svg) return;

    svg.style.cursor = "crosshair";
    const guide = svg.querySelector(".chart-guide");
    const halo = svg.querySelector(".chart-halo");
    if (guide) guide.setAttribute("visibility", "hidden");
    if (halo) halo.setAttribute("visibility", "hidden");

    svg.querySelectorAll(".chart-dot").forEach(dot => {
      dot.classList.remove("is-active");
      const baseR = CHART_SERIES_STYLE[dot.dataset.algo]?.radius || 4;
      dot.setAttribute("r", String(baseR));
    });

    svg.querySelectorAll("text[data-order-label]").forEach(txt => {
      txt.setAttribute("fill", "#334155");
      txt.setAttribute("font-size", "10");
    });
  }

  /** Populates the floating tooltip with exact WT or TAT, sibling values, and a click hint. */
  function renderTooltipContent(meta, point) {
    const tip = $("chartTooltip");
    const orderVals = meta.valuesByOrder[point.orderId] || {};
    const otherRows = ALGO_KEYS
      .filter(k => k !== point.algoKey)
      .map(k => {
        const val = orderVals[k];
        const formatted = typeof val === "number" ? `${fmt(val)}s` : "Pending";
        return `
          <div class="chart-tooltip-row">
            <span class="chart-tooltip-algo">
              <span class="chart-tooltip-swatch" style="background:${ALGO_META[k].color}"></span>
              ${escapeHtml(ALGO_META[k].short)}
            </span>
            <span>${formatted}</span>
          </div>`;
      }).join("");

    tip.innerHTML = `
      <div class="chart-tooltip-head">
        <span class="chart-tooltip-order">Order ${escapeHtml(point.orderId)}</span>
        <span class="chart-tooltip-metric">${meta.metricShort} · ${meta.metricFull}</span>
      </div>
      <div class="chart-tooltip-focus">
        <span class="chart-tooltip-algo">
          <span class="chart-tooltip-swatch" style="background:${point.color}"></span>
          ${escapeHtml(point.algoShort)}
        </span>
        <span class="chart-tooltip-val">${fmt(point.val)}s</span>
      </div>
      <div class="chart-tooltip-others">${otherRows}</div>
      <div class="chart-tooltip-hint">Click to view in ${escapeHtml(point.algoShort)} table</div>
    `;
    tip.setAttribute("aria-hidden", "false");
    tip.classList.add("visible");
  }

  /** Positions the floating tooltip near a chart point while clamping within the viewport. */
  function positionTooltipAtPoint(chartId, point) {
    const container = $(chartId);
    const tip = $("chartTooltip");
    if (!container || !tip) return;
    const svg = container.querySelector(".svg-box svg");
    if (!svg) return;

    const svgRect = svg.getBoundingClientRect();
    const anchorX = svgRect.left + point.x;
    const anchorY = svgRect.top + point.y;

    const tipRect = tip.getBoundingClientRect();
    const tipW = tipRect.width || 220;
    const tipH = tipRect.height || 120;
    const margin = 12;

    let left = anchorX + 16;
    if (left + tipW > window.innerWidth - margin) {
      left = anchorX - tipW - 16;
    }
    left = Math.max(margin, Math.min(window.innerWidth - tipW - margin, left));

    let top = anchorY - tipH / 2;
    if (top < margin) top = anchorY + 18;
    if (top + tipH > window.innerHeight - margin) {
      top = Math.max(margin, anchorY - tipH - 18);
    }

    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  }

  /** Hides the floating chart tooltip and resets any highlighted point. */
  function hideChartTooltip() {
    if (hoveredPoint) {
      clearChartHighlight(hoveredPoint.chartId);
      hoveredPoint = null;
    }
    const tip = $("chartTooltip");
    if (tip) {
      tip.classList.remove("visible");
      tip.setAttribute("aria-hidden", "true");
    }
  }

  /** Attaches delegated pointer hover/tap and click-to-jump listeners to a chart container. */
  function bindChartTooltip(chartId) {
    const container = $(chartId);
    if (!container) return;

    /** Finds the nearest plotted order point to a pointer or click event inside the chart SVG. */
    const findNearestPoint = (e) => {
      const meta = chartMeta[chartId];
      const svg = container.querySelector(".svg-box svg");
      if (!meta || !svg || !meta.points.length) return null;

      const rect = svg.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;

      // Ignore pointer positions outside the SVG drawing area
      if (px < 0 || py < 0 || px > rect.width || py > rect.height) {
        return null;
      }

      let best = null;
      let bestDist = Infinity;
      const isTouch = e.pointerType === "touch" ||
        (!e.pointerType && window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
      const maxHitRadius = isTouch ? 56 : 42;

      for (const pt of meta.points) {
        const dist = Math.hypot(pt.x - px, pt.y - py);
        if (dist < bestDist) {
          bestDist = dist;
          best = pt;
        }
      }

      if (!best || bestDist > maxHitRadius) return null;
      return { meta, point: best, svg };
    };

    const handlePointer = (e) => {
      const hit = findNearestPoint(e);
      if (!hit) {
        const svg = container.querySelector(".svg-box svg");
        if (svg) svg.style.cursor = "crosshair";
        hideChartTooltip();
        return;
      }

      // Show a pointer cursor when hovering directly over an interactive data point
      hit.svg.style.cursor = "pointer";

      if (hoveredPoint && hoveredPoint.chartId !== chartId) {
        clearChartHighlight(hoveredPoint.chartId);
      }

      hoveredPoint = {
        chartId,
        metricKey: hit.meta.metricKey,
        orderId: hit.point.orderId,
        algoKey: hit.point.algoKey
      };

      applyChartHighlight(chartId, hit.point);
      renderTooltipContent(hit.meta, hit.point);
      positionTooltipAtPoint(chartId, hit.point);
    };

    container.addEventListener("pointermove", handlePointer);
    container.addEventListener("pointerdown", handlePointer);
    container.addEventListener("click", (e) => {
      const hit = findNearestPoint(e);
      if (!hit) return;
      jumpToOrderInTable(hit.point.algoKey, hit.point.orderId, hit.meta.metricKey);
    });
    container.addEventListener("pointerleave", () => {
      if (hoveredPoint && hoveredPoint.chartId === chartId) hideChartTooltip();
    });
    container.addEventListener("scroll", () => {
      if (hoveredPoint && hoveredPoint.chartId === chartId) hideChartTooltip();
    }, true);
  }

  /* ------------------------------------------------------------------------
     Comparison, Stations, Gantt Timelines & Results Table
     ------------------------------------------------------------------------ */

  /** Renders WT/TAT comparison graphs, Performance (WT) ring, best badges, and KPI summary cards. */
  function renderComparison() {
    const avgs = {
      fcfs: getAverages(state.engines.fcfs),
      sjfNp: getAverages(state.engines.sjfNp),
      sjfP: getAverages(state.engines.sjfP)
    };
    renderRing(avgs);

    const wtList = ALGO_KEYS.filter(k => avgs[k].avgWt !== null).map(k => ({ k, v: avgs[k].avgWt }));
    const tatList = ALGO_KEYS.filter(k => avgs[k].avgTat !== null).map(k => ({ k, v: avgs[k].avgTat }));
    const bestWt = wtList.length ? wtList.reduce((a, b) => (b.v < a.v ? b : a)) : null;
    const bestTat = tatList.length ? tatList.reduce((a, b) => (b.v < a.v ? b : a)) : null;

    const badge = $("bestBadge");
    if (bestWt) {
      badge.textContent = `Best: ${ALGO_META[bestWt.k].short} (${fmt(bestWt.v)})`;
      badge.className = "best-pill";
    } else {
      badge.className = "best-pill hidden";
      badge.textContent = "";
    }

    $("bestBanner").textContent = bestWt && bestTat
      ? `Lowest Avg WT: ${ALGO_META[bestWt.k].name} (${fmt(bestWt.v)}) · Lowest Avg TAT: ${ALGO_META[bestTat.k].name} (${fmt(bestTat.v)})`
      : state.liveTimerState === "running"
        ? (state.orderRegistry.length
          ? "Simulation is running — waiting for orders to complete to compare WT & TAT."
          : "Simulation is running in IDLE — place orders to compare WT & TAT across algorithms.")
        : state.liveTimerState === "paused"
          ? (state.orderRegistry.length
            ? "Simulation is paused — resume to complete orders and compare WT & TAT."
            : "Simulation is paused with no orders yet — place orders or resume to compare WT & TAT.")
          : "Add orders and start the simulation to compare WT & TAT across algorithms.";

    renderChartPanel("wtChart", "waitingTime");
    renderChartPanel("tatChart", "turnaroundTime");

    $("summaryCards").innerHTML = ALGO_KEYS.map(k => {
      const a = avgs[k];
      const isBest = bestWt && a.avgWt !== null && Math.abs(a.avgWt - bestWt.v) < 1e-6;
      return `<div class="summary-box${isBest ? " best" : ""}">
        <span>${ALGO_META[k].name} ${isBest ? "★ Best" : ""}</span>
        <strong>${a.avgWt !== null ? fmt(a.avgWt) : "—"} <small style="font-size:11px;color:#64748b">Avg WT</small></strong>
        <small style="font-size:11px;color:#64748b">Avg TAT: ${a.avgTat !== null ? fmt(a.avgTat) : "—"} · ${a.count} done</small>
      </div>`;
    }).join("");
  }

  /** Renders live packing progress bars and next-up queue chips for all three algorithms. */
  function renderStations() {
    $("executionContent").innerHTML = ALGO_KEYS.map(k => {
      const eng = state.engines[k];
      const meta = ALGO_META[k];
      const cur = eng.current;
      const pct = cur ? Math.min(100, ((cur.preparationTime - cur.remainingTime) / cur.preparationTime) * 100) : 0;
      const nextChips = eng.waiting.slice(0, 3).map(o => `<span class="next-chip">${escapeHtml(o.id)}</span>`).join(" → ");
      return `
        <div class="station-card">
          <div class="station-head ${k}"><span>${meta.name}</span><span>${cur ? `${fmt(cur.remainingTime)}s` : "Idle"}</span></div>
          <div class="station-body">
            <div class="station-row"><strong>${cur ? `Packing ${escapeHtml(cur.id)}` : "Waiting for order"}</strong><span>${cur ? `Burst ${fmt(cur.preparationTime)}s` : "—"}</span></div>
            <div class="station-bar"><i style="width:${pct}%;background:${meta.color}"></i></div>
            <div class="station-next"><span>Next Up:</span>${nextChips || "<span>Queue empty</span>"}</div>
          </div>
        </div>`;
    }).join("");
  }

  /** Renders an execution Gantt timeline while preserving horizontal scroll position. */
  function renderGantt(key, chartId, axisId) {
    const eng = state.engines[key];
    const chart = $(chartId);
    const axis = $(axisId);
    if (!eng.segments.length) {
      chart.innerHTML = '<div class="empty-box">Waiting for simulation to start.</div>';
      axis.innerHTML = "";
      return;
    }

    const prevScrollLeft = chart.scrollLeft;
    const wasAtRight = chart.scrollWidth - chart.clientWidth - prevScrollLeft < 24;
    const segs = eng.segments.filter(s => s.end > s.start + EPSILON || s.active);

    chart.innerHTML = segs.map(s => {
      const dur = Math.max(s.end - s.start, 0.08);
      const label = s.type === "idle" ? "IDLE" : s.id;
      return `<div class="gantt-seg ${s.type === "idle" ? "idle" : key}" style="--seg-flex:${dur}"><strong>${escapeHtml(label)}</strong><small>${fmt(s.start)}–${fmt(s.end)}</small></div>`;
    }).join("");
    axis.innerHTML = `<span>${fmt(eng.segments[0].start)}</span><span>${fmt(state.time)}</span>`;

    chart.scrollLeft = wasAtRight ? chart.scrollWidth : prevScrollLeft;
  }

  /** Clears any active jump-to-order highlight in the results table. */
  function clearOrderHighlight() {
    if (highlightTimer !== null) {
      clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    highlightedOrder = null;
    document.querySelectorAll("#ordersBody tr.row-highlight").forEach(tr => {
      tr.classList.remove("row-highlight", "row-highlight-fcfs", "row-highlight-sjfNp", "row-highlight-sjfP");
    });
    document.querySelectorAll("#ordersBody td.cell-highlight").forEach(td => {
      td.classList.remove("cell-highlight");
    });
  }

  /** Switches the active algorithm tab button and re-renders the results table. */
  function setActiveTab(algoKey) {
    if (!ALGO_KEYS.includes(algoKey)) return;
    state.activeTab = algoKey;
    document.querySelectorAll(".tab-btn").forEach(b => {
      b.classList.toggle("active", b.dataset.algo === algoKey);
    });
    renderTable();
  }

  /** Switches to the clicked algorithm's table tab, scrolls to the order row, and highlights it. */
  function jumpToOrderInTable(algoKey, orderId, metricKey) {
    try {
      const engine = state.engines[algoKey];
      if (!engine || !engine.orders.some(o => o.id === orderId)) return;

      hideChartTooltip();
      clearOrderHighlight();

      highlightedOrder = {
        algoKey,
        orderId,
        metricKey,
        expiresAt: Date.now() + 2800
      };

      setActiveTab(algoKey);

      // Locate the rendered row safely via dataset (handles "#" order IDs without selector escaping)
      const row = Array.from(document.querySelectorAll("#ordersBody tr[data-order-id]"))
        .find(tr => tr.dataset.orderId === orderId);
      if (row) {
        const target = row.querySelector("td.cell-highlight") || row;
        target.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
      }

      // Clear the highlight smoothly after 2.8 seconds
      highlightTimer = setTimeout(() => {
        clearOrderHighlight();
      }, 2800);
    } catch (err) {
      console.error("Failed to jump to order in table:", err);
    }
  }

  /** Renders the order metrics table for the currently selected algorithm tab. */
  function renderTable() {
    const eng = state.engines[state.activeTab];
    const sorted = [...eng.orders].sort((a, b) => a.arrivalTime - b.arrivalTime || a.sequence - b.sequence);
    const body = $("ordersBody");
    if (!sorted.length) {
      body.innerHTML = '<tr><td colspan="7" class="table-empty">No orders yet. Place an order to get started.</td></tr>';
      return;
    }

    // Preserve active jump-to-order highlight across 40ms simulation ticks until it expires
    const activeHl = highlightedOrder &&
      highlightedOrder.algoKey === state.activeTab &&
      Date.now() < highlightedOrder.expiresAt
      ? highlightedOrder
      : null;

    body.innerHTML = sorted.map(o => {
      const isRowHl = Boolean(activeHl && activeHl.orderId === o.id);
      const rowCls = isRowHl ? ` class="row-highlight row-highlight-${state.activeTab}"` : "";
      const wtCls = isRowHl && activeHl.metricKey === "waitingTime" ? ' class="cell-highlight"' : "";
      const tatCls = isRowHl && activeHl.metricKey === "turnaroundTime" ? ' class="cell-highlight"' : "";
      return `
      <tr data-order-id="${escapeHtml(o.id)}"${rowCls}>
        <td>${escapeHtml(o.id)}</td>
        <td>${fmt(o.arrivalTime)}s</td>
        <td>${o.startTime !== null ? `${fmt(o.startTime)}s` : "—"}</td>
        <td>${o.finishTime !== null ? `${fmt(o.finishTime)}s` : "—"}</td>
        <td${wtCls}>${o.waitingTime !== null ? `${fmt(o.waitingTime)}s` : "—"}</td>
        <td${tatCls}>${o.turnaroundTime !== null ? `${fmt(o.turnaroundTime)}s` : "—"}</td>
        <td><span class="badge badge-${o.status}">${statusLabel[o.status]}</span></td>
      </tr>`;
    }).join("");
  }

  /** Master render pass updating every dashboard section. */
  function render() {
    renderStatus();
    renderComparison();
    renderStations();
    renderGantt("fcfs", "ganttFcfs", "axisFcfs");
    renderGantt("sjfNp", "ganttSjfNp", "axisSjfNp");
    renderGantt("sjfP", "ganttSjfP", "axisSjfP");
    renderTable();
  }

  /* ------------------------------------------------------------------------
     Initialization & Event Listeners
     ------------------------------------------------------------------------ */

  function init() {
    try {
      // Place new order form handler
      $("orderForm").addEventListener("submit", e => {
        e.preventDefault();
        try {
          const input = $("prepTime");
          const burst = Number(input.value);
          if (!Number.isFinite(burst) || burst <= 0) {
            setMessage("Enter a valid packing time greater than zero.", "error");
            input.focus();
            return;
          }
          // Sync clock and active IDLE bars to the exact moment the order is placed
          if (state.liveTimerState === "running") {
            syncClock(performance.now());
          }
          const id = addOrderToAll(burst, null, state.time);
          setMessage(`${id} placed across FCFS, SJF-NP, and SJF-P at t = ${fmt(state.time)}s.`, "success");
          input.value = "";
          if (state.liveTimerState === "running") {
            if (state.status === "completed") state.status = "running";
            Object.values(state.engines).forEach(chooseNextOrder);
          } else if (state.liveTimerState === "paused" && state.status === "completed") {
            state.status = "paused";
          }
          render();
        } catch (err) {
          console.error("Failed to place order:", err);
          setMessage("Could not place order due to an unexpected error.", "error");
        }
      });

      // Algorithm table tab switching
      document.querySelectorAll(".tab-btn").forEach(btn => {
        btn.addEventListener("click", () => {
          if (highlightedOrder && highlightedOrder.algoKey !== btn.dataset.algo) {
            clearOrderHighlight();
          }
          setActiveTab(btn.dataset.algo);
        });
      });

      // Playback control listeners
      $("startBtn").addEventListener("click", startSimulation);
      $("pauseBtn").addEventListener("click", pauseSimulation);
      $("resumeBtn").addEventListener("click", resumeSimulation);
      $("resetBtn").addEventListener("click", resetSimulation);
      $("speedSelect").addEventListener("change", e => {
        const parsedSpeed = Number(e.target.value);
        if (Number.isFinite(parsedSpeed) && parsedSpeed > 0) {
          // Commit elapsed time at the previous speed before applying the new multiplier
          if (state.liveTimerState === "running") {
            syncClock(performance.now());
          }
          state.speed = parsedSpeed;
        }
        render();
      });

      // Interactive hover/tap tooltips and click-to-jump for both comparison graphs
      bindChartTooltip("wtChart");
      bindChartTooltip("tatChart");

      // Re-layout comparison charts smoothly on resize and clear stale tooltips on scroll
      let resizeRaf = null;
      window.addEventListener("resize", () => {
        hideChartTooltip();
        if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(() => {
          resizeRaf = null;
          renderComparison();
        });
      });

      window.addEventListener("scroll", () => {
        if (hoveredPoint) hideChartTooltip();
      }, { passive: true });

      render();
    } catch (err) {
      console.error("Initialization error:", err);
      setMessage("Failed to initialize the scheduler. Verify index.html, style.css, and script.js are loaded.", "error");
    }
  }

  init();
})();