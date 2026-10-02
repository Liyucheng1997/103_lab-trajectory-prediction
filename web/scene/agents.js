import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { canonicalType, clamp, hashString, worldFromPoint, wrapAngle } from "./common.js";
import { createPedestrian } from "./pedestrians.js";
import { buildAgentTrajectories, TYPE_COLORS } from "./trajectories.js";
import { createVehicle } from "./vehicles.js";

/*
 * 主体（车辆/行人）= 运动学轨迹 + 三维模型 + 轨迹图层 + 感知框 + 标签。
 * 时间轴：t ∈ [-(T_obs - dt), T_pred]，t ≤ 0 沿观测历史运动，t > 0 沿选定预测模式运动。
 */

const MANEUVER_LABELS = {
  straight: "直行",
  left: "左转",
  right: "右转",
  uturn: "掉头",
  stop: "停止",
};

function headingOf(a, b) {
  return Math.atan2(b[1] - a[1], b[0] - a[0]);
}

function initialHeading(points) {
  for (let i = points.length - 1; i > 0; i -= 1) {
    if (Math.hypot(points[i][0] - points[i - 1][0], points[i][1] - points[i - 1][1]) > 0.05) {
      return headingOf(points[i - 1], points[i]);
    }
  }
  return 0;
}

/** 根据历史末端航向与预测末端航向的差值，粗分驾驶意图。 */
export function classifyManeuver(history, trajectory, type) {
  const start = history.at(-1);
  const end = trajectory.at(-1);
  const displacement = Math.hypot(end[0] - start[0], end[1] - start[1]);
  if (displacement < (type === "vehicle" ? 3 : 0.8)) return "stop";
  const h0 = initialHeading(history);
  const tail = trajectory.length >= 3 ? trajectory.at(-3) : start;
  const h1 = headingOf(tail, end);
  const delta = wrapAngle(h1 - h0);
  if (Math.abs(delta) > 2.5) return "uturn";
  if (delta > 0.55) return "left";
  if (delta < -0.55) return "right";
  return "straight";
}

export function maneuverLabel(key) {
  return MANEUVER_LABELS[key] || key;
}

class KinematicTrack {
  constructor(history, trajectory, dt) {
    this.dt = dt;
    this.history = history;
    this.setTrajectory(trajectory);
  }

  setTrajectory(trajectory) {
    const points = [...this.history, ...(trajectory || [])];
    this.t0 = -(this.history.length - 1) * this.dt;
    this.t1 = (trajectory?.length || 0) * this.dt;
    this.curve = new THREE.CatmullRomCurve3(
      points.map((point) => worldFromPoint(point)),
      false,
      "centripetal",
    );
    if (points.length === 1) this.curve.points.push(this.curve.points[0].clone());
    this.fallbackHeading = initialHeading(this.history);
  }

  position(time, target = new THREE.Vector3()) {
    const span = Math.max(this.t1 - this.t0, 1e-6);
    const u = clamp((time - this.t0) / span, 0, 1);
    return this.curve.getPoint(u, target);
  }

  /** 位置、速度、加速度、航向、横摆角速度。 */
  sample(time) {
    const h = 0.12;
    const p = this.position(time);
    const pa = this.position(time - h);
    const pb = this.position(time + h);
    const pc = this.position(time + 2 * h);
    const vx = (pb.x - pa.x) / (2 * h);
    const vz = (pb.z - pa.z) / (2 * h);
    const speed = Math.hypot(vx, vz);
    const speedAhead = Math.hypot(pc.x - p.x, pc.z - p.z) / (2 * h);
    const heading = speed > 0.25 ? Math.atan2(-vz, vx) : null;
    const headingAhead = speedAhead > 0.25 ? Math.atan2(-(pc.z - p.z), pc.x - p.x) : heading;
    const yawRate = heading !== null && headingAhead !== null ? wrapAngle(headingAhead - heading) / h : 0;
    return {
      position: p,
      speed,
      acceleration: (speedAhead - speed) / h,
      heading,
      yawRate,
    };
  }
}

function cornerBrackets(length, width, height, color) {
  // 感知框：只画 8 个角的 L 形折线，比完整线框更接近车载感知可视化风格
  const hx = length / 2;
  const hz = width / 2;
  const segments = [];
  const k = 0.28;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      for (const y of [0, height]) {
        const sy = y === 0 ? 1 : -1;
        const x = sx * hx;
        const z = sz * hz;
        segments.push(x, y, z, x - sx * length * k, y, z);
        segments.push(x, y, z, x, y, z - sz * width * k);
        segments.push(x, y, z, x, y + sy * height * k, z);
      }
    }
  }
  // 车头方向指示
  segments.push(hx, height, 0, hx + Math.min(1.2, length * 0.25), height, 0);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(segments, 3));
  const material = new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95, depthTest: true });
  return new THREE.LineSegments(geometry, material);
}

function selectionRing(radius, color) {
  const material = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const ring = new THREE.Mesh(new THREE.RingGeometry(radius * 0.92, radius, 48), material);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.06;
  ring.visible = false;
  return ring;
}

export class Agent {
  constructor({ agent, prediction, dt }) {
    this.id = agent.id;
    this.type = canonicalType(agent.type);
    this.rawType = agent.type;
    this.history = agent.history.map((point) => [Number(point[0]), Number(point[1])]);
    this.prediction = prediction || null;
    this.dt = dt;
    // 统一按概率排名重新编号，rank 即数组下标
    this.modes = prediction
      ? [...prediction.modes]
          .sort((a, b) => a.rank - b.rank)
          .map((mode, index) => ({
            ...mode,
            rank: index,
            maneuver: classifyManeuver(this.history, mode.trajectory, canonicalType(agent.type)),
          }))
      : [];
    this.selectedRank = 0;
    this.color = TYPE_COLORS[this.type];

    const seed = hashString(this.id);
    this.model = this.type === "vehicle" ? createVehicle({ seed }) : createPedestrian({ seed });
    this.model.object.traverse((object) => {
      object.userData.agentId = this.id;
    });

    this.root = new THREE.Group();
    this.root.name = `agent-${this.id}`;
    this.body = new THREE.Group();
    this.body.add(this.model.object);
    this.model.object.position.x = -(this.model.centerX || 0);

    const boxLength = this.model.length + (this.type === "vehicle" ? 0.25 : 0.25);
    const boxWidth = this.model.width + 0.25;
    this.brackets = cornerBrackets(boxLength, boxWidth, this.model.height + 0.15, this.color);
    this.body.add(this.brackets);
    this.ring = selectionRing(this.type === "vehicle" ? 3.2 : 0.9, this.color);
    this.body.add(this.ring);

    this.labelElement = document.createElement("div");
    this.labelElement.className = `agent-label ${this.type}`;
    this.labelElement.innerHTML = `<b></b><span></span>`;
    this.labelElement.querySelector("b").textContent = this.id;
    this.label = new CSS2DObject(this.labelElement);
    this.label.position.set(0, this.model.height + 0.9, 0);
    this.label.center.set(0.5, 1);
    this.body.add(this.label);
    this.root.add(this.body);

    this.trajectories = buildAgentTrajectories({
      agent,
      prediction: prediction ? { ...prediction, modes: this.modes } : null,
      type: this.type,
      dt,
    });
    this.track = new KinematicTrack(this.history, this.modes[0]?.trajectory, dt);
    this.heading = this.track.fallbackHeading;
    this.lastTime = null;
    this.labelTimer = 0;
    this.state = { speed: 0, heading: this.heading, acceleration: 0, position: new THREE.Vector3() };
  }

  get selectedMode() {
    return this.modes[this.selectedRank] || null;
  }

  selectMode(rank) {
    if (!this.modes[rank]) return;
    this.selectedRank = rank;
    this.track.setTrajectory(this.modes[rank].trajectory);
    this.trajectories.setHighlight(rank);
    this.lastTime = null;
  }

  setSelected(selected) {
    this.ring.visible = selected;
    this.labelElement.classList.toggle("selected", selected);
    this.brackets.material.color.set(selected ? "#ffffff" : this.color);
  }

  /**
   * @param {number} time 仿真时间 (s)
   * @param {number} frameDt 真实帧间隔 (s)
   * @param {number} clock 墙钟时间 (s)，用于转向灯闪烁等
   * @param {number} night 0~1
   */
  update(time, frameDt, clock, night) {
    const sample = this.track.sample(time);
    const simDelta = this.lastTime === null ? 0 : time - this.lastTime;
    const jump = this.lastTime === null || Math.abs(simDelta) > 0.5;
    this.lastTime = time;

    if (sample.heading !== null) {
      const diff = wrapAngle(sample.heading - this.heading);
      this.heading = jump ? sample.heading : this.heading + diff * clamp(frameDt * 10, 0, 1);
    }
    this.body.position.copy(sample.position);
    this.body.rotation.y = this.heading;
    this.state = { ...sample, heading: this.heading };

    const distance = jump ? 0 : sample.speed * simDelta;
    if (this.type === "vehicle") {
      const spec = this.model.spec;
      const wheelBase = spec.wheels[0] - spec.wheels[1];
      const steer = Math.atan((wheelBase * sample.yawRate) / Math.max(sample.speed, 1.5));
      const mode = this.selectedMode;
      let signal = 0;
      if (mode && time > -2.5 && time < this.track.t1 * 0.7) {
        if (mode.maneuver === "left" || mode.maneuver === "uturn") signal = -1;
        if (mode.maneuver === "right") signal = 1;
      }
      this.model.update({
        distance,
        steer,
        braking: sample.acceleration < -1.2 || sample.speed < 0.4,
        signal,
        time: clock,
        night,
      });
    } else {
      this.model.update({ distance, speed: sample.speed, dt: frameDt, time: clock });
    }

    if (this.ring.visible) {
      const pulse = 1 + Math.sin(clock * 4) * 0.06;
      this.ring.scale.setScalar(pulse);
    }
    this.trajectories.setTime(clock);

    this.labelTimer -= frameDt;
    if (this.labelTimer <= 0) {
      this.labelTimer = 0.15;
      const kmh = sample.speed * 3.6;
      this.labelElement.querySelector("span").textContent =
        this.type === "vehicle" ? `${kmh.toFixed(0)} km/h` : `${sample.speed.toFixed(1)} m/s`;
    }
  }

  /** 供信息面板显示的摘要。 */
  describe() {
    const mode = this.selectedMode;
    const position = this.state.position;
    return {
      id: this.id,
      type: this.type,
      rawType: this.rawType,
      model: this.type === "vehicle" ? `${this.model.spec.label} · ${this.model.paint}` : "行人",
      speed: this.state.speed,
      heading: ((this.heading * 180) / Math.PI + 360) % 360,
      position: [position.x, -position.z],
      selectedRank: this.selectedRank,
      modes: this.modes.map((item) => ({
        rank: item.rank,
        probability: item.probability,
        maneuver: maneuverLabel(item.maneuver),
        end: item.trajectory.at(-1),
        color: this.trajectories.modes[item.rank]?.color,
      })),
      selectedMode: mode
        ? { rank: mode.rank, probability: mode.probability, maneuver: maneuverLabel(mode.maneuver) }
        : null,
    };
  }
}
