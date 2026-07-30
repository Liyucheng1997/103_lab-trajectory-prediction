import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const canvas = document.querySelector("#scene-canvas");
const viewport = document.querySelector(".viewport");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x252b2e);

const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 300);
const defaultCamera = new THREE.Vector3(34, 42, 38);
camera.position.copy(defaultCamera);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.07;
controls.minDistance = 18;
controls.maxDistance = 110;
controls.maxPolarAngle = Math.PI * 0.47;
controls.target.set(0, 0, 0);

scene.add(new THREE.HemisphereLight(0xdcecff, 0x3b3d38, 2.3));
const sun = new THREE.DirectionalLight(0xfff5df, 3.2);
sun.position.set(-24, 42, 18);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = -50;
sun.shadow.camera.right = 50;
sun.shadow.camera.top = 50;
sun.shadow.camera.bottom = -50;
scene.add(sun);

const staticRoot = new THREE.Group();
const dynamicRoot = new THREE.Group();
scene.add(staticRoot, dynamicRoot);

const modeColors = [0x35c4d5, 0xf1c84b, 0xf06f5f, 0x5bc58a, 0xa98bea, 0xe7ecee];
const typeColors = { vehicle: 0x35c4d5, pedestrian: 0xf06f5f };
let currentPayload = null;
let currentPrediction = null;
let animationRunning = true;
let animatedAgents = [];
let lastTrainingState = "idle";
let toastTimer = null;

function plane(width, depth, material, y = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, 0.16, depth), material);
  mesh.position.y = y;
  mesh.receiveShadow = true;
  return mesh;
}

function buildIntersection() {
  const groundMaterial = new THREE.MeshStandardMaterial({ color: 0x68706d, roughness: 1 });
  const asphaltMaterial = new THREE.MeshStandardMaterial({ color: 0x2e3437, roughness: 0.92 });
  const curbMaterial = new THREE.MeshStandardMaterial({ color: 0xaeb5b3, roughness: 0.95 });
  const paintMaterial = new THREE.MeshStandardMaterial({ color: 0xe6e9e4, roughness: 0.8 });

  staticRoot.add(plane(100, 100, groundMaterial, -0.2));
  staticRoot.add(plane(100, 14, asphaltMaterial, 0));
  staticRoot.add(plane(14, 100, asphaltMaterial, 0.01));

  for (const side of [-1, 1]) {
    const horizontalCurb = plane(100, 0.45, curbMaterial, 0.13);
    horizontalCurb.position.z = side * 7.2;
    staticRoot.add(horizontalCurb);
    const verticalCurb = plane(0.45, 100, curbMaterial, 0.14);
    verticalCurb.position.x = side * 7.2;
    staticRoot.add(verticalCurb);
  }

  for (let offset = -46; offset <= 46; offset += 8) {
    if (Math.abs(offset) < 9) continue;
    const dashH = plane(3.8, 0.12, paintMaterial, 0.13);
    dashH.position.x = offset;
    staticRoot.add(dashH);
    const dashV = plane(0.12, 3.8, paintMaterial, 0.14);
    dashV.position.z = offset;
    staticRoot.add(dashV);
  }

  const crosswalkPositions = [-9.1, 9.1];
  for (const distance of crosswalkPositions) {
    for (let lane = -5.4; lane <= 5.4; lane += 1.35) {
      const stripeH = plane(0.78, 2.4, paintMaterial, 0.16);
      stripeH.position.set(lane, 0.16, distance);
      staticRoot.add(stripeH);
      const stripeV = plane(2.4, 0.78, paintMaterial, 0.17);
      stripeV.position.set(distance, 0.17, lane);
      staticRoot.add(stripeV);
    }
  }

  const poleMaterial = new THREE.MeshStandardMaterial({ color: 0x22282b, metalness: 0.55, roughness: 0.35 });
  const lampMaterial = new THREE.MeshStandardMaterial({ color: 0xf1c84b, emissive: 0x806000, emissiveIntensity: 0.45 });
  [[-10, -10], [10, -10], [-10, 10], [10, 10]].forEach(([x, z]) => {
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 4.6, 12), poleMaterial);
    pole.position.set(x, 2.3, z);
    pole.castShadow = true;
    const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.65, 0.4), lampMaterial);
    lamp.position.set(x, 4.5, z);
    lamp.castShadow = true;
    staticRoot.add(pole, lamp);
  });
}

function canonicalType(type) {
  return ["pedestrian", "person"].includes(String(type).toLowerCase())
    ? "pedestrian"
    : "vehicle";
}

function worldPoint(point, height = 0.3) {
  return new THREE.Vector3(Number(point[0]), height, Number(point[1]));
}

function makeLine(points, color, opacity = 1) {
  const geometry = new THREE.BufferGeometry().setFromPoints(points);
  const material = new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity });
  return new THREE.Line(geometry, material);
}

function makeTube(points, color, radius = 0.11, opacity = 1) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const geometry = new THREE.TubeGeometry(curve, Math.max(24, points.length * 5), radius, 8, false);
  const material = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.32,
    transparent: opacity < 1,
    opacity,
    roughness: 0.48,
  });
  const tube = new THREE.Mesh(geometry, material);
  return { tube, curve };
}

function makeVehicle(color) {
  const group = new THREE.Group();
  const bodyMaterial = new THREE.MeshStandardMaterial({ color, roughness: 0.38, metalness: 0.22 });
  const glassMaterial = new THREE.MeshStandardMaterial({ color: 0x17282e, roughness: 0.22, metalness: 0.35 });
  const body = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.75, 1.35), bodyMaterial);
  body.position.y = 0.63;
  body.castShadow = true;
  const cabin = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.54, 1.15), glassMaterial);
  cabin.position.set(-0.15, 1.23, 0);
  cabin.castShadow = true;
  group.add(body, cabin);
  return group;
}

function makePedestrian(color) {
  const group = new THREE.Group();
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.62 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.3, 0.78, 5, 10), material);
  body.position.y = 0.9;
  body.castShadow = true;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.25, 16, 12), material);
  head.position.y = 1.72;
  head.castShadow = true;
  group.add(body, head);
  return group;
}

function disposeObject(root) {
  root.traverse((object) => {
    object.geometry?.dispose();
    if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
    else object.material?.dispose();
  });
}

function clearDynamicScene() {
  disposeObject(dynamicRoot);
  dynamicRoot.clear();
  animatedAgents = [];
}

function addAgent(agent, predictionAgent) {
  const type = canonicalType(agent.type);
  const color = typeColors[type];
  const historyPoints = agent.history.map((point) => worldPoint(point, 0.34));
  const historyTube = makeTube(historyPoints, color, 0.09, 0.92).tube;
  dynamicRoot.add(historyTube);

  const entity = type === "pedestrian" ? makePedestrian(color) : makeVehicle(color);
  const current = historyPoints.at(-1);
  entity.position.copy(current);
  dynamicRoot.add(entity);

  if (!predictionAgent) return;
  const sortedModes = [...predictionAgent.modes].sort((a, b) => a.rank - b.rank);
  sortedModes.forEach((mode, rank) => {
    const points = [current, ...mode.trajectory.map((point) => worldPoint(point, 0.38 + rank * 0.018))];
    const opacity = rank === 0 ? 0.96 : Math.max(0.2, 0.62 - rank * 0.075);
    if (rank === 0) {
      const { tube, curve } = makeTube(points, color, 0.12 + mode.probability * 0.2, opacity);
      dynamicRoot.add(tube);
      animatedAgents.push({ entity, curve, type });
    } else {
      dynamicRoot.add(makeLine(points, modeColors[rank % modeColors.length], opacity));
    }
  });
}

function renderSceneData(payload, prediction = null) {
  clearDynamicScene();
  const predictionMap = new Map((prediction?.agents || []).map((agent) => [agent.id, agent]));
  payload.agents.forEach((agent) => addAgent(agent, predictionMap.get(agent.id)));

  const modeCount = prediction?.agents?.reduce((sum, agent) => sum + agent.modes.length, 0) || 0;
  document.querySelector("#agent-count").textContent = payload.agents.length;
  document.querySelector("#mode-count").textContent = modeCount;
  document.querySelector("#horizon-value").textContent = prediction
    ? `${(prediction.prediction_dt * prediction.prediction_steps).toFixed(1)} s`
    : "0.0 s";
  renderLegend(prediction);
}

function renderLegend(prediction) {
  const legend = document.querySelector("#trajectory-legend");
  legend.replaceChildren();
  if (!prediction?.agents?.length) return;
  prediction.agents.forEach((agent) => {
    const top = [...agent.modes].sort((a, b) => a.rank - b.rank)[0];
    const row = document.createElement("div");
    row.className = "legend-agent";
    const label = document.createElement("span");
    const swatch = document.createElement("i");
    swatch.className = "legend-swatch";
    swatch.style.backgroundColor = canonicalType(agent.type) === "pedestrian" ? "#f06f5f" : "#35c4d5";
    label.append(swatch, document.createTextNode(agent.id));
    const probability = document.createElement("strong");
    probability.textContent = `${(top.probability * 100).toFixed(1)}%`;
    row.append(label, probability);
    legend.append(row);
  });
}

function resizeRenderer() {
  const width = viewport.clientWidth;
  const height = viewport.clientHeight;
  if (!width || !height) return;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
}

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const elapsed = clock.getElapsedTime();
  if (animationRunning) {
    const t = (elapsed % 7) / 7;
    animatedAgents.forEach(({ entity, curve, type }) => {
      const point = curve.getPointAt(t);
      const tangent = curve.getTangentAt(Math.min(1, t + 0.002));
      entity.position.copy(point);
      if (type === "vehicle") entity.rotation.y = Math.atan2(tangent.z, tangent.x);
    });
  }
  controls.update();
  renderer.render(scene, camera);
}

async function api(path, options = {}) {
  try {
    const response = await fetch(path, {
      headers: { "Content-Type": "application/json", ...(options.headers || {}) },
      ...options,
    });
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
      return { state: "idle", run_id: "演示模式", message: "线上为演示版，训练请本地运行后端" };
    }
    if (path === "/api/train") {
      throw new Error("线上为演示版，训练功能请在本地运行 Python 后端");
    }
    throw err;
  }
}

function showToast(message, isError = false) {
  const toast = document.querySelector("#toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 3600);
}

async function loadSample() {
  try {
    currentPayload = await api("/api/sample");
    document.querySelector("#scene-json").value = JSON.stringify(currentPayload, null, 2);
    renderSceneData(currentPayload, currentPrediction);
  } catch (error) {
    showToast(error.message, true);
  }
}

async function runPrediction(silent = false) {
  const button = document.querySelector("#predict-button");
  try {
    currentPayload = JSON.parse(document.querySelector("#scene-json").value);
    button.disabled = true;
    button.textContent = "预测中";
    currentPrediction = await api("/api/predict", {
      method: "POST",
      body: JSON.stringify(currentPayload),
    });
    renderSceneData(currentPayload, currentPrediction);
    document.querySelector("#checkpoint-name").textContent = currentPrediction.model.checkpoint;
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
  const chip = document.querySelector("#status-chip");
  chip.dataset.state = status.state;
  document.querySelector("#status-text").textContent = stateNames[status.state] || status.state;
  document.querySelector("#run-id").textContent = status.run_id || "未开始";
  document.querySelector("#progress-label").textContent = status.message || "等待训练";
  document.querySelector("#progress-value").textContent = `${status.epoch || 0} / ${status.total_epochs || 0}`;
  const progress = status.total_epochs ? (status.epoch / status.total_epochs) * 100 : 0;
  document.querySelector("#progress-bar").style.width = `${progress}%`;

  const last = status.history?.at(-1);
  document.querySelector("#metric-ade").textContent = formatMetric(last?.val_minADE);
  document.querySelector("#metric-fde").textContent = formatMetric(last?.val_minFDE);
  document.querySelector("#metric-loss").textContent = formatMetric(last?.train_loss);
  document.querySelector("#metric-lr").textContent = last?.learning_rate?.toExponential(1) || "--";

  const model = status.model || {};
  document.querySelector("#model-source").textContent = model.checkpoint || "无可用模型";
  document.querySelector("#checkpoint-name").textContent = model.checkpoint || "--";
  document.querySelector("#best-score").textContent = formatMetric(model.best_minADE);
  document.querySelector("#best-epoch").textContent = model.epoch ?? "--";

  const trainButton = document.querySelector("#train-button");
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
  try {
    updateTrainingStatus(await api("/api/status"));
  } catch (error) {
    document.querySelector("#status-chip").dataset.state = "error";
    document.querySelector("#status-text").textContent = "服务断开";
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

document.querySelector("#training-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    epochs: Number(document.querySelector("#epochs").value),
    batch_size: Number(document.querySelector("#batch-size").value),
    train_scenes: Number(document.querySelector("#train-scenes").value),
    val_scenes: Number(document.querySelector("#val-scenes").value),
    device: document.querySelector("#device").value,
  };
  try {
    updateTrainingStatus(await api("/api/train", { method: "POST", body: JSON.stringify(payload) }));
    showToast("训练任务已启动");
  } catch (error) {
    showToast(error.message, true);
  }
});

document.querySelector("#predict-button").addEventListener("click", () => runPrediction());
document.querySelector("#load-sample").addEventListener("click", loadSample);
document.querySelector("#reset-camera").addEventListener("click", () => {
  camera.position.copy(defaultCamera);
  controls.target.set(0, 0, 0);
  controls.update();
});
document.querySelector("#toggle-animation").addEventListener("click", (event) => {
  animationRunning = !animationRunning;
  event.currentTarget.textContent = animationRunning ? "暂停动画" : "播放动画";
});

window.addEventListener("resize", resizeRenderer);
new ResizeObserver(resizeRenderer).observe(viewport);

buildIntersection();
resizeRenderer();
animate();
await loadSample();
await pollStatus();
await runPrediction(true);
setInterval(pollStatus, 1000);
