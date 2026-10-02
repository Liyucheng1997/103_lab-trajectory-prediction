import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Sky } from "three/addons/objects/Sky.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { Agent } from "./agents.js";
import { clamp, disposeObject, lerp } from "./common.js";
import { buildEnvironment } from "./environment.js";
import { configureTextures } from "./textures.js";
import { setHeadlightBeams } from "./vehicles.js";

/*
 * TrafficViewer：三维场景的唯一入口。
 * 负责渲染管线（PBR + 天空 IBL + 级联式软阴影 + Bloom + ACES 色调映射）、
 * 昼夜切换、时间轴回放、相机预设/跟随、拾取与建筑遮挡淡化。
 * UI 层（app.js）只通过公开方法与回调和它交互。
 */

const DAY = {
  sunElevation: 38,
  sunAzimuth: 215,
  sunIntensity: 3.1,
  sunColor: new THREE.Color(0xfff0dc),
  hemiIntensity: 1.05,
  envIntensity: 0.32,
  fog: new THREE.Color(0xc4cfd6),
  exposure: 0.82,
  bloomStrength: 0.16,
  bloomThreshold: 0.92,
};
const NIGHT = {
  sunElevation: -7,
  sunAzimuth: 215,
  sunIntensity: 0.32,
  sunColor: new THREE.Color(0x9db4ff),
  hemiIntensity: 0.16,
  envIntensity: 0.03,
  fog: new THREE.Color(0x0b111a),
  exposure: 0.95,
  bloomStrength: 0.42,
  bloomThreshold: 0.78,
};

const CAMERA_PRESETS = {
  orbit: { position: new THREE.Vector3(44, 38, 50), target: new THREE.Vector3(0, 0, 0) },
  bev: { position: new THREE.Vector3(0, 92, 0.01), target: new THREE.Vector3(0, 0, 0) },
};

const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export class TrafficViewer {
  constructor({ canvas, container }) {
    this.canvas = canvas;
    this.container = container;
    this.listeners = { time: [], select: [], frame: [] };

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = DAY.exposure;
    configureTextures(this.renderer);

    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(DAY.fog.clone(), 150, 560);

    this.camera = new THREE.PerspectiveCamera(40, 1, 0.3, 6000);
    this.camera.position.copy(CAMERA_PRESETS.orbit.position);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 220;
    this.controls.maxPolarAngle = Math.PI * 0.485;
    this.controls.target.copy(CAMERA_PRESETS.orbit.target);
    this.controls.addEventListener("start", () => {
      this.tween = null;
    });

    this.setupLighting();
    this.setupPostprocessing();

    this.labelRenderer = new CSS2DRenderer();
    this.labelRenderer.domElement.className = "label-layer";
    container.appendChild(this.labelRenderer.domElement);

    this.environment = buildEnvironment();
    this.scene.add(this.environment.root);

    this.dynamicRoot = new THREE.Group();
    this.dynamicRoot.name = "agents";
    this.scene.add(this.dynamicRoot);

    this.agents = [];
    this.selectedId = null;
    this.layers = { labels: true, boxes: true, allModes: true, buildings: true };
    this.cameraMode = "orbit";
    this.tween = null;

    this.time = 0;
    this.tMin = 0;
    this.tMax = 0;
    this.playing = true;
    this.speed = 1;
    this.hold = 0;

    this.night = 0;
    this.nightTarget = 0;
    this.applyLighting(0);

    this.clock = new THREE.Clock();
    this.elapsed = 0;
    this.raycaster = new THREE.Raycaster();
    this.pointer = { x: 0, y: 0, down: null };
    this.bindPointer();

    this.resize();
    new ResizeObserver(() => this.resize()).observe(container);
    this.renderer.setAnimationLoop(() => this.frame());
  }

  // ------------------------------------------------------------------------------------------
  // 渲染管线
  // ------------------------------------------------------------------------------------------

  setupLighting() {
    this.sky = new Sky();
    this.sky.scale.setScalar(4500);
    const skyUniforms = this.sky.material.uniforms;
    skyUniforms.turbidity.value = 3.2;
    skyUniforms.rayleigh.value = 1.9;
    skyUniforms.mieCoefficient.value = 0.004;
    skyUniforms.mieDirectionalG.value = 0.82;
    this.scene.add(this.sky);

    this.hemi = new THREE.HemisphereLight(0xdfeeff, 0x4b4a42, DAY.hemiIntensity);
    this.scene.add(this.hemi);

    this.sun = new THREE.DirectionalLight(DAY.sunColor, DAY.sunIntensity);
    this.sun.castShadow = true;
    const size = this.renderer.capabilities.maxTextureSize >= 8192 ? 4096 : 2048;
    this.sun.shadow.mapSize.set(size, size);
    const s = 80;
    Object.assign(this.sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 400 });
    this.sun.shadow.bias = -0.0003;
    this.sun.shadow.normalBias = 0.035;
    this.sun.shadow.radius = 3;
    this.scene.add(this.sun, this.sun.target);
    this.sunDirection = new THREE.Vector3();

    // 天空环境光照（IBL）：用独立的天空场景预滤波，给车漆与玻璃提供真实反射
    this.pmrem = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    this.envSky = new Sky();
    this.envSky.scale.setScalar(900);
    Object.keys(skyUniforms).forEach((key) => {
      if (key !== "sunPosition" && key !== "up") this.envSky.material.uniforms[key].value = skyUniforms[key].value;
    });
    envScene.add(this.envSky);
    this.envScene = envScene;
    this.updateEnvironmentMap(DAY);
  }

  updateEnvironmentMap(preset) {
    const direction = new THREE.Vector3().setFromSphericalCoords(
      1,
      THREE.MathUtils.degToRad(90 - Math.max(preset.sunElevation, 12)),
      THREE.MathUtils.degToRad(preset.sunAzimuth),
    );
    this.envSky.material.uniforms.sunPosition.value.copy(direction);
    this.envTarget?.dispose();
    this.envTarget = this.pmrem.fromScene(this.envScene, 0.04, 1, 2000);
    this.scene.environment = this.envTarget.texture;
  }

  setupPostprocessing() {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), DAY.bloomStrength, 0.45, DAY.bloomThreshold);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
  }

  applyLighting(n) {
    const elevation = lerp(DAY.sunElevation, NIGHT.sunElevation, n);
    const phi = THREE.MathUtils.degToRad(90 - elevation);
    const theta = THREE.MathUtils.degToRad(DAY.sunAzimuth);
    this.sunDirection.setFromSphericalCoords(1, phi, theta);
    this.sky.material.uniforms.sunPosition.value.copy(this.sunDirection);

    // 夜间直射光改为月光：方向固定在高空，避免地平线以下的光源
    const lightDirection = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - Math.max(elevation, 35)), theta + n * 0.8);
    this.sun.position.copy(lightDirection.multiplyScalar(160));
    this.sun.target.position.set(0, 0, 0);
    this.sun.intensity = lerp(DAY.sunIntensity, NIGHT.sunIntensity, n);
    this.sun.color.copy(DAY.sunColor).lerp(NIGHT.sunColor, n);
    this.hemi.intensity = lerp(DAY.hemiIntensity, NIGHT.hemiIntensity, n);
    this.scene.environmentIntensity = lerp(DAY.envIntensity, NIGHT.envIntensity, n);
    this.scene.fog.color.copy(DAY.fog).lerp(NIGHT.fog, n);
    this.renderer.toneMappingExposure = lerp(DAY.exposure, NIGHT.exposure, n);
    this.bloom.strength = lerp(DAY.bloomStrength, NIGHT.bloomStrength, n);
    this.bloom.threshold = lerp(DAY.bloomThreshold, NIGHT.bloomThreshold, n);
    this.environment.setNight?.(n);
    setHeadlightBeams(n);
  }

  resize() {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    this.renderer.setSize(width, height, false);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(width, height);
    this.bloom.resolution.set(width / 2, height / 2);
    this.labelRenderer.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  // ------------------------------------------------------------------------------------------
  // 数据
  // ------------------------------------------------------------------------------------------

  setData(payload, prediction = null) {
    this.clearAgents();
    const dt = Number(prediction?.prediction_dt ?? payload.history_dt ?? 0.5);
    const predictionMap = new Map((prediction?.agents || []).map((agent) => [agent.id, agent]));
    this.agents = (payload.agents || []).map((agent) => new Agent({ agent, prediction: predictionMap.get(agent.id), dt }));
    this.agents.forEach((agent) => {
      this.dynamicRoot.add(agent.trajectories.group, agent.root);
    });

    const historyLength = Math.max(1, ...this.agents.map((agent) => agent.history.length));
    const predictionSteps = Math.max(0, ...this.agents.map((agent) => agent.modes[0]?.trajectory.length || 0));
    this.dt = dt;
    this.tMin = -(historyLength - 1) * dt;
    this.tMax = predictionSteps * dt;
    this.time = this.tMin;
    this.hold = 0;
    this.applyLayers();

    const keep = this.agents.find((agent) => agent.id === this.selectedId);
    this.selectedId = null;
    if (keep) this.select(keep.id);
    else this.emit("select", null);
    this.agents.forEach((agent) => agent.update(this.time, 0, this.elapsed, this.night));
    this.emit("time", this.timeState());
  }

  clearAgents() {
    this.agents.forEach((agent) => {
      agent.root.removeFromParent();
      agent.trajectories.group.removeFromParent();
      disposeObject(agent.root);
      disposeObject(agent.trajectories.group);
    });
    this.agents = [];
  }

  // ------------------------------------------------------------------------------------------
  // 时间轴
  // ------------------------------------------------------------------------------------------

  timeState() {
    return { time: this.time, tMin: this.tMin, tMax: this.tMax, playing: this.playing, speed: this.speed, dt: this.dt };
  }

  setPlaying(playing) {
    this.playing = playing;
    if (playing && this.time >= this.tMax) this.time = this.tMin;
    this.emit("time", this.timeState());
  }

  setSpeed(speed) {
    this.speed = speed;
    this.emit("time", this.timeState());
  }

  setTime(time) {
    this.time = clamp(time, this.tMin, this.tMax);
    this.hold = 0;
    this.emit("time", this.timeState());
  }

  stepTime(direction) {
    const dt = this.dt || 0.5;
    this.setTime(Math.round(this.time / dt) * dt + direction * dt);
  }

  // ------------------------------------------------------------------------------------------
  // 相机
  // ------------------------------------------------------------------------------------------

  setCameraMode(mode) {
    if (mode === "follow") {
      if (!this.selectedId) {
        const first = this.agents.find((agent) => agent.type === "vehicle") || this.agents[0];
        if (!first) return false;
        this.select(first.id);
      }
      this.cameraMode = "follow";
      this.controls.enabled = false;
      this.tween = null;
      return true;
    }
    this.cameraMode = mode;
    this.controls.enabled = true;
    this.flyTo(CAMERA_PRESETS[mode] || CAMERA_PRESETS.orbit);
    return true;
  }

  resetCamera() {
    this.setCameraMode(this.cameraMode === "bev" ? "bev" : "orbit");
  }

  flyTo({ position, target }, duration = 1.1) {
    this.tween = {
      fromPosition: this.camera.position.clone(),
      fromTarget: this.controls.target.clone(),
      toPosition: position.clone(),
      toTarget: target.clone(),
      t: 0,
      duration,
    };
  }

  updateCamera(dt) {
    if (this.cameraMode === "follow") {
      const agent = this.agents.find((item) => item.id === this.selectedId);
      if (!agent) {
        this.setCameraMode("orbit");
        return;
      }
      const back = agent.type === "vehicle" ? 12 : 6;
      const up = agent.type === "vehicle" ? 5.2 : 3;
      const heading = agent.heading;
      const position = agent.body.position;
      const desired = new THREE.Vector3(position.x - Math.cos(heading) * back, up, position.z + Math.sin(heading) * back);
      const look = new THREE.Vector3(position.x + Math.cos(heading) * 6, 0.8, position.z - Math.sin(heading) * 6);
      this.camera.position.lerp(desired, 1 - Math.exp(-dt * 3.2));
      this.controls.target.lerp(look, 1 - Math.exp(-dt * 5));
      this.camera.lookAt(this.controls.target);
      return;
    }
    if (this.tween) {
      const tween = this.tween;
      tween.t = Math.min(1, tween.t + dt / tween.duration);
      const k = easeInOut(tween.t);
      this.camera.position.lerpVectors(tween.fromPosition, tween.toPosition, k);
      this.controls.target.lerpVectors(tween.fromTarget, tween.toTarget, k);
      if (tween.t >= 1) this.tween = null;
    }
    this.controls.update();
  }

  // ------------------------------------------------------------------------------------------
  // 交互
  // ------------------------------------------------------------------------------------------

  bindPointer() {
    this.canvas.addEventListener("pointerdown", (event) => {
      this.pointer.down = { x: event.clientX, y: event.clientY };
    });
    this.canvas.addEventListener("pointerup", (event) => {
      const down = this.pointer.down;
      this.pointer.down = null;
      if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
      const id = this.pick(event);
      if (id) this.select(id);
      else if (this.cameraMode !== "follow") this.select(null);
    });
    this.canvas.addEventListener("pointermove", (event) => {
      if (this.pointer.down) return;
      this.canvas.style.cursor = this.pick(event) ? "pointer" : "";
    });
  }

  pick(event) {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.agents.map((agent) => agent.model.object), true);
    const hit = hits.find((item) => item.object.userData.agentId);
    return hit ? hit.object.userData.agentId : null;
  }

  select(id) {
    this.selectedId = id;
    this.agents.forEach((agent) => agent.setSelected(agent.id === id));
    this.emit("select", id ? this.describe(id) : null);
  }

  selectMode(id, rank) {
    const agent = this.agents.find((item) => item.id === id);
    if (!agent) return;
    agent.selectMode(rank);
    agent.update(this.time, 0, this.elapsed, this.night);
    if (this.selectedId === id) this.emit("select", this.describe(id));
  }

  describe(id) {
    return this.agents.find((agent) => agent.id === id)?.describe() || null;
  }

  setNight(night) {
    this.nightTarget = night ? 1 : 0;
  }

  setLayer(name, value) {
    this.layers[name] = value;
    this.applyLayers();
  }

  applyLayers() {
    this.labelRenderer.domElement.style.display = this.layers.labels ? "" : "none";
    this.environment.buildingRoot.visible = this.layers.buildings;
    this.agents.forEach((agent) => {
      agent.brackets.visible = this.layers.boxes;
      agent.trajectories.setShowAll(this.layers.allModes);
    });
  }

  on(event, callback) {
    this.listeners[event].push(callback);
  }

  emit(event, payload) {
    this.listeners[event].forEach((callback) => callback(payload));
  }

  get signals() {
    return this.environment.signals;
  }

  // ------------------------------------------------------------------------------------------
  // 帧循环
  // ------------------------------------------------------------------------------------------

  updateOcclusion(dt) {
    // 相机与关注点之间的建筑自动淡化，保证路口与轨迹始终可见
    const focusPoints = [this.controls.target.clone()];
    const selected = this.agents.find((agent) => agent.id === this.selectedId);
    if (selected) focusPoints.push(selected.body.position.clone().setY(1));
    const origin = this.camera.position;
    const ray = new THREE.Ray();
    const hit = new THREE.Vector3();
    this.environment.buildings.forEach((building) => {
      let occluding = building.box.containsPoint(origin);
      for (const point of focusPoints) {
        if (occluding) break;
        const direction = point.clone().sub(origin);
        const distance = direction.length();
        ray.set(origin, direction.normalize());
        if (ray.intersectBox(building.box, hit) && hit.distanceTo(origin) < distance) occluding = true;
      }
      const target = occluding ? 0.14 : 1;
      building.opacity += (target - building.opacity) * (1 - Math.exp(-dt * 8));
      const transparent = building.opacity < 0.985;
      building.materials.forEach((material) => {
        if (material.transparent !== transparent) {
          material.transparent = transparent;
          material.depthWrite = !transparent;
          material.needsUpdate = true;
        }
        material.opacity = transparent ? building.opacity : 1;
      });
      building.group.traverse((object) => {
        if (object.isMesh) object.castShadow = !transparent || building.opacity > 0.6;
      });
    });
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    this.elapsed += dt;

    if (Math.abs(this.night - this.nightTarget) > 1e-3) {
      this.night += Math.sign(this.nightTarget - this.night) * Math.min(Math.abs(this.nightTarget - this.night), dt * 0.9);
      this.applyLighting(easeInOut(this.night));
    }

    if (this.playing && this.tMax > this.tMin) {
      if (this.time < this.tMax) {
        this.time = Math.min(this.tMax, this.time + dt * this.speed);
      } else {
        this.hold += dt;
        if (this.hold > 1.4) {
          this.time = this.tMin;
          this.hold = 0;
        }
      }
      this.emit("time", this.timeState());
    }

    const nightLevel = easeInOut(this.night);
    this.agents.forEach((agent) => agent.update(this.time, dt, this.elapsed, nightLevel));
    this.environment.update(this.elapsed, nightLevel);
    this.updateCamera(dt);
    if (this.layers.buildings) this.updateOcclusion(dt);

    this.composer.render(dt);
    this.labelRenderer.render(this.scene, this.camera);
    this.emit("frame", dt);
  }
}
