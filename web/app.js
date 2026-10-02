import { canonicalType } from "./scene/common.js";
import { MODE_COLORS, TYPE_COLORS } from "./scene/trajectories.js";
import { TrafficViewer } from "./scene/viewer.js";

const $ = (selector) => document.querySelector(selector);

const viewer = new TrafficViewer({ canvas: $("#scene-canvas"), container: $(".viewport") });
// 调试入口：URL 带 ?debug 时可在控制台通过 window.viewer 访问场景
if (new URLSearchParams(window.location.search).has("debug")) window.viewer = viewer;

let currentPayload = null;
let currentPrediction = null;
let lastTrainingState = "idle";
let toastTimer = null;
let demoMode = false; // 无后端（GitHub Pages）时为 true，停止状态轮询

// ----------------------------------------------------------------------------------------------
// 场景数据
// ----------------------------------------------------------------------------------------------

function renderSceneData(payload, prediction = null) {
  viewer.setData(payload, prediction);
  const modeCount = prediction?.agents?.reduce((sum, agent) => sum + agent.modes.length, 0) || 0;
  $("#agent-count").textContent = payload.agents.length;
  $("#mode-count").textContent = modeCount;
  $("#horizon-value").textContent = prediction
    ? `${(prediction.prediction_dt * prediction.prediction_steps).toFixed(1)} s`
    : "0.0 s";
  renderLegend(prediction);
  updateTimelinePhases();
}

function renderLegend(prediction) {
  const legend = $("#trajectory-legend");
  legend.replaceChildren();
  if (!prediction?.agents?.length) {
    legend.hidden = true;
    return;
  }
  legend.hidden = false;

  const key = document.createElement("div");
  key.className = "legend-key";
  const maxModes = Math.max(...prediction.agents.map((agent) => agent.modes.length));
  for (let rank = 0; rank < Math.min(maxModes, MODE_COLORS.length); rank += 1) {
    const item = document.createElement("span");
    const swatch = document.createElement("i");
    swatch.style.background = MODE_COLORS[rank];
    item.append(swatch, document.createTextNode(rank === 0 ? "Top-1" : `#${rank + 1}`));
    key.append(item);
  }
  legend.append(key);

  prediction.agents.forEach((agent) => {
    const top = [...agent.modes].sort((a, b) => a.rank - b.rank)[0];
    const row = document.createElement("button");
    row.type = "button";
    row.className = "legend-agent";
    row.dataset.agentId = agent.id;
    const label = document.createElement("span");
    const swatch = document.createElement("i");
    swatch.className = "legend-swatch";
    swatch.style.backgroundColor = TYPE_COLORS[canonicalType(agent.type)];
    label.append(swatch, document.createTextNode(agent.id));
    const probability = document.createElement("strong");
    probability.textContent = `${(top.probability * 100).toFixed(1)}%`;
    row.append(label, probability);
    row.addEventListener("click", () => viewer.select(agent.id));
    legend.append(row);
  });
}

// ----------------------------------------------------------------------------------------------
// 选中主体信息卡
// ----------------------------------------------------------------------------------------------

function renderAgentCard(info) {
  const card = $("#agent-card");
  document.querySelectorAll(".legend-agent").forEach((row) => {
    row.classList.toggle("active", row.dataset.agentId === info?.id);
  });
  if (!info) {
    card.hidden = true;
    if (viewer.cameraMode === "follow") setCameraMode("orbit");
    return;
  }
  card.hidden = false;
  card.dataset.type = info.type;
  $("#agent-card-type").textContent = info.type === "vehicle" ? "车辆" : "行人";
  $("#agent-card-id").textContent = info.id;
  $("#agent-card-model").textContent = info.model;
  updateAgentStats(info);

  const list = $("#agent-card-modes");
  list.replaceChildren();
  info.modes.forEach((mode) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = mode.rank === info.selectedRank ? "active" : "";
    button.innerHTML = `<i></i><span class="mode-rank"></span><span class="mode-maneuver"></span><span class="mode-bar"><b></b></span><strong></strong>`;
    button.querySelector("i").style.background = mode.color;
    button.querySelector(".mode-rank").textContent = mode.rank === 0 ? "Top-1" : `#${mode.rank + 1}`;
    button.querySelector(".mode-maneuver").textContent = mode.maneuver;
    button.querySelector(".mode-bar b").style.width = `${Math.min(100, mode.probability * 100)}%`;
    button.querySelector(".mode-bar b").style.background = mode.color;
    button.querySelector("strong").textContent = `${(mode.probability * 100).toFixed(1)}%`;
    button.title = `终点 (${mode.end[0].toFixed(1)}, ${mode.end[1].toFixed(1)}) m`;
    button.addEventListener("click", () => viewer.selectMode(info.id, mode.rank));
    item.append(button);
    list.append(item);
  });
  if (!info.modes.length) {
    const empty = document.createElement("li");
    empty.className = "mode-empty";
    empty.textContent = "暂无预测结果";
    list.append(empty);
  }
}

function updateAgentStats(info) {
  if (!info) return;
  $("#agent-card-speed").textContent =
    info.type === "vehicle" ? `${(info.speed * 3.6).toFixed(1)} km/h` : `${info.speed.toFixed(2)} m/s`;
  $("#agent-card-heading").textContent = `${info.heading.toFixed(0)}°`;
  $("#agent-card-position").textContent = `(${info.position[0].toFixed(1)}, ${info.position[1].toFixed(1)})`;
}

viewer.on("select", renderAgentCard);
$("#agent-card-close").addEventListener("click", () => viewer.select(null));

// ----------------------------------------------------------------------------------------------
// 时间轴
// ----------------------------------------------------------------------------------------------

const timeline = $("#timeline");
let scrubbing = false;
let statsTimer = 0;

function updateTimelinePhases() {
  const { tMin, tMax } = viewer.timeState();
  const span = Math.max(tMax - tMin, 1e-6);
  const observed = ((0 - tMin) / span) * 100;
  timeline.min = String(tMin);
  timeline.max = String(tMax);
  timeline.step = "0.01";
  $(".timeline-track").style.setProperty("--observed", `${observed}%`);
  $("#phase-observed").style.width = `${observed}%`;
  $("#phase-predicted").style.width = `${100 - observed}%`;
}

viewer.on("time", ({ time, playing }) => {
  if (!scrubbing) timeline.value = String(time);
  const sign = time > 0.001 ? "+" : time < -0.001 ? "−" : "";
  $("#time-value").textContent = `t = ${sign}${Math.abs(time).toFixed(1)} s`;
  $("#time-value").dataset.phase = time > 0.001 ? "predicted" : "observed";
  const button = $("#toggle-animation");
  button.classList.toggle("paused", !playing);
  button.setAttribute("aria-label", playing ? "暂停" : "播放");
});

viewer.on("frame", (dt) => {
  statsTimer -= dt;
  if (statsTimer > 0) return;
  statsTimer = 0.2;
  if (viewer.selectedId) updateAgentStats(viewer.describe(viewer.selectedId));
  const signals = viewer.signals;
  $("#signal-ew").dataset.state = signals.EW.car;
  $("#signal-ns").dataset.state = signals.NS.car;
});

timeline.addEventListener("input", () => {
  scrubbing = true;
  viewer.setPlaying(false);
  viewer.setTime(Number(timeline.value));
});
timeline.addEventListener("change", () => {
  scrubbing = false;
});
$("#toggle-animation").addEventListener("click", () => viewer.setPlaying(!viewer.playing));
$("#step-back").addEventListener("click", () => {
  viewer.setPlaying(false);
  viewer.stepTime(-1);
});
$("#step-forward").addEventListener("click", () => {
  viewer.setPlaying(false);
  viewer.stepTime(1);
});
$("#playback-speed").addEventListener("change", (event) => viewer.setSpeed(Number(event.target.value)));

// ----------------------------------------------------------------------------------------------
// 视图工具栏
// ----------------------------------------------------------------------------------------------

function setCameraMode(mode) {
  if (!viewer.setCameraMode(mode)) {
    showToast("当前场景没有可跟随的主体", true);
    return;
  }
  document.querySelectorAll("[data-camera]").forEach((button) => {
    button.classList.toggle("active", button.dataset.camera === mode);
  });
}

document.querySelectorAll("[data-camera]").forEach((button) => {
  button.addEventListener("click", () => setCameraMode(button.dataset.camera));
});
$("#reset-camera").addEventListener("click", () => setCameraMode(viewer.cameraMode === "bev" ? "bev" : "orbit"));

function toggleNight() {
  const button = $("#toggle-night");
  const night = button.getAttribute("aria-pressed") !== "true";
  button.setAttribute("aria-pressed", String(night));
  button.querySelector(".tool-icon").className = `tool-icon ${night ? "moon" : "sun"}`;
  button.querySelector("span:last-child").textContent = night ? "夜间" : "白天";
  viewer.setNight(night);
}
$("#toggle-night").addEventListener("click", toggleNight);

const layerButton = $("#layer-button");
const layerPanel = $("#layer-panel");
layerButton.addEventListener("click", (event) => {
  event.stopPropagation();
  layerPanel.hidden = !layerPanel.hidden;
  layerButton.setAttribute("aria-expanded", String(!layerPanel.hidden));
});
document.addEventListener("click", (event) => {
  if (!layerPanel.hidden && !event.target.closest(".layer-menu")) {
    layerPanel.hidden = true;
    layerButton.setAttribute("aria-expanded", "false");
  }
});
document.querySelectorAll("[data-layer]").forEach((input) => {
  input.addEventListener("change", () => viewer.setLayer(input.dataset.layer, input.checked));
});

document.addEventListener("keydown", (event) => {
  if (event.target.closest("input, textarea, select") || event.ctrlKey || event.metaKey || event.altKey) return;
  const actions = {
    " ": () => viewer.setPlaying(!viewer.playing),
    ArrowLeft: () => {
      viewer.setPlaying(false);
      viewer.stepTime(-1);
    },
    ArrowRight: () => {
      viewer.setPlaying(false);
      viewer.stepTime(1);
    },
    1: () => setCameraMode("orbit"),
    2: () => setCameraMode("bev"),
    3: () => setCameraMode("follow"),
    n: toggleNight,
    r: () => setCameraMode(viewer.cameraMode === "bev" ? "bev" : "orbit"),
    Escape: () => viewer.select(null),
  };
  const action = actions[event.key] || actions[event.key.toLowerCase?.()];
  if (!action) return;
  event.preventDefault();
  action();
});

// ----------------------------------------------------------------------------------------------
// 后端接口
// ----------------------------------------------------------------------------------------------

async function api(path, options = {}) {
  let responded = false;
  try {
    const response = await fetch(path, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
    responded = true;
    const body = await response.json();
    if (!response.ok) throw new Error(body.error || `Request failed: ${response.status}`);
    return body;
  } catch (err) {
    /* 线上演示模式（GitHub Pages 无后端）：降级到内置示例数据 */
    if (path === "/api/sample") {
      const r = await fetch("demo/sample_scene.json");
      if (r.ok) return r.json();
    }
    if (path === "/api/predict") {
      const r = await fetch("demo/demo_prediction.json");
      if (r.ok) {
        const data = await r.json();
        showToast("线上演示模式：展示预置预测结果，实时推理请本地运行后端");
        return { ...data, model: data.model || { checkpoint: "demo_prediction.json", source: "预置演示" } };
      }
    }
    if (path === "/api/status") {
      // 有响应但不是 API（静态托管）才进入演示模式；本地后端短暂断开时继续轮询
      demoMode = responded && err instanceof SyntaxError;
      if (!demoMode) throw err;
      return { state: "idle", run_id: "演示模式", message: "线上为演示版，训练请本地运行后端" };
    }
    if (path === "/api/train") {
      throw new Error("线上为演示版，训练功能请在本地运行 Python 后端");
    }
    throw err;
  }
}

function showToast(message, isError = false) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3600);
}

async function loadSample() {
  try {
    currentPayload = await api("/api/sample");
    $("#scene-json").value = JSON.stringify(currentPayload, null, 2);
    renderSceneData(currentPayload, currentPrediction);
  } catch (error) {
    showToast(error.message, true);
  }
}

async function runPrediction(silent = false) {
  const button = $("#predict-button");
  try {
    currentPayload = JSON.parse($("#scene-json").value);
    button.disabled = true;
    button.textContent = "预测中";
    currentPrediction = await api("/api/predict", {
      method: "POST",
      body: JSON.stringify(currentPayload),
    });
    renderSceneData(currentPayload, currentPrediction);
    $("#checkpoint-name").textContent = currentPrediction.model.checkpoint;
    if (!silent) showToast(`预测完成，使用 ${currentPrediction.model.source}`);
  } catch (error) {
    showToast(error.message, true);
  } finally {
    button.disabled = false;
    button.textContent = "使用最佳模型预测";
  }
}

function formatMetric(value, digits = 3) {
  return Number.isFinite(Number(value)) ? Number(value).toFixed(digits) : "--";
}

function updateTrainingStatus(status) {
  const stateNames = { idle: "就绪", running: "训练中", completed: "已完成", error: "失败" };
  const chip = $("#status-chip");
  chip.dataset.state = status.state;
  $("#status-text").textContent = stateNames[status.state] || status.state;
  $("#run-id").textContent = status.run_id || "未开始";
  $("#progress-label").textContent = status.message || "等待训练";
  $("#progress-value").textContent = `${status.epoch || 0} / ${status.total_epochs || 0}`;
  const progress = status.total_epochs ? (status.epoch / status.total_epochs) * 100 : 0;
  $("#progress-bar").style.width = `${progress}%`;

  const last = status.history?.at(-1);
  $("#metric-ade").textContent = formatMetric(last?.val_minADE);
  $("#metric-fde").textContent = formatMetric(last?.val_minFDE);
  $("#metric-loss").textContent = formatMetric(last?.train_loss);
  $("#metric-lr").textContent = last?.learning_rate?.toExponential(1) || "--";

  const model = status.model || {};
  $("#model-source").textContent = model.checkpoint || "无可用模型";
  $("#checkpoint-name").textContent = model.checkpoint || "--";
  $("#best-score").textContent = formatMetric(model.best_minADE);
  $("#best-epoch").textContent = model.epoch ?? "--";

  const trainButton = $("#train-button");
  const running = status.state === "running";
  trainButton.disabled = running;
  trainButton.classList.toggle("loading", running);
  trainButton.querySelector("span:last-child").textContent = running ? "训练进行中" : "开始训练";

  if (lastTrainingState === "running" && status.state === "completed") {
    showToast(status.global_best_updated ? "训练完成，已更新全局最佳模型" : "训练完成，保留原全局最佳模型");
    runPrediction(true);
  } else if (lastTrainingState === "running" && status.state === "error") {
    showToast(status.message || "训练失败", true);
  }
  lastTrainingState = status.state;
}

async function pollStatus() {
  if (demoMode) return;
  try {
    updateTrainingStatus(await api("/api/status"));
  } catch (error) {
    $("#status-chip").dataset.state = "error";
    $("#status-text").textContent = "服务断开";
  }
}

document.querySelectorAll(".tab-button").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".tab-button").forEach((item) => {
      const active = item === button;
      item.classList.toggle("active", active);
      item.setAttribute("aria-selected", String(active));
    });
    document.querySelectorAll(".tab-panel").forEach((panel) => {
      const active = panel.id === `${button.dataset.tab}-panel`;
      panel.classList.toggle("active", active);
      panel.hidden = !active;
    });
  });
});

$("#training-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    epochs: Number($("#epochs").value),
    batch_size: Number($("#batch-size").value),
    train_scenes: Number($("#train-scenes").value),
    val_scenes: Number($("#val-scenes").value),
    device: $("#device").value,
  };
  try {
    updateTrainingStatus(await api("/api/train", { method: "POST", body: JSON.stringify(payload) }));
    showToast("训练任务已启动");
  } catch (error) {
    showToast(error.message, true);
  }
});

$("#predict-button").addEventListener("click", () => runPrediction());
$("#load-sample").addEventListener("click", loadSample);

await loadSample();
await pollStatus();
await runPrediction(true);
setInterval(pollStatus, 1000);
