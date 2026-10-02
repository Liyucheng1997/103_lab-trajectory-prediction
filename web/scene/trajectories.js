import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { worldFromPoint } from "./common.js";

/*
 * 轨迹可视化
 * ----------
 * - 历史轨迹：贴地渐隐飘带 + 观测采样点。
 * - 预测模式：贴地飘带，宽度/不透明度随概率变化，Top-1 带流动箭头纹理；
 *   终点圆环 + 方向箭头，每 1 s 一个时间刻度点。
 * 全部采用自定义 ShaderMaterial，一个模式只需一次绘制调用。
 */

export const MODE_COLORS = ["#3fd3e3", "#f3c84b", "#f27b6b", "#5fcf8f", "#ae90f0", "#c9d2d6"];
export const TYPE_COLORS = { vehicle: "#3fd3e3", pedestrian: "#f27b6b" };

const ribbonVertex = /* glsl */ `
  attribute float along;
  varying vec2 vUv;
  varying float vAlong;
  void main() {
    vUv = uv;
    vAlong = along;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ribbonFragment = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  uniform float uFlow;
  uniform float uWidth;
  uniform float uFadeStart;
  uniform float uFadeEnd;
  uniform float uHighlight;
  varying vec2 vUv;
  varying float vAlong;
  void main() {
    float across = abs(vUv.y - 0.5) * 2.0;
    float edge = 1.0 - smoothstep(0.78, 1.0, across);
    float rim = smoothstep(0.55, 0.85, across) * (1.0 - smoothstep(0.85, 1.0, across));
    float fade = mix(uFadeStart, uFadeEnd, vUv.x);
    float d = fract((vAlong - across * uWidth * 0.6) / 1.6 - uTime * 0.85);
    float chevron = smoothstep(0.0, 0.05, d) * (1.0 - smoothstep(0.2, 0.3, d)) * uFlow;
    vec3 color = uColor * (1.0 + chevron * 0.9 + rim * 0.35 + uHighlight * 0.25);
    float alpha = uOpacity * fade * edge * (0.5 + rim * 0.5 + chevron * 0.45 + uHighlight * 0.2);
    gl_FragColor = vec4(color, clamp(alpha, 0.0, 1.0));
  }
`;

function ribbonMaterial({ color, opacity, flow = 0, width, fadeStart = 1, fadeEnd = 0.35 }) {
  return new THREE.ShaderMaterial({
    vertexShader: ribbonVertex,
    fragmentShader: ribbonFragment,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    uniforms: {
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uTime: { value: 0 },
      uFlow: { value: flow },
      uWidth: { value: width },
      uFadeStart: { value: fadeStart },
      uFadeEnd: { value: fadeEnd },
      uHighlight: { value: 0 },
    },
  });
}

/** 沿平滑曲线生成贴地飘带几何体（XZ 平面）。 */
export function ribbonGeometry(points, width, height = 0.05, samplesPerSegment = 10) {
  const curve = new THREE.CatmullRomCurve3(points, false, "centripetal");
  const count = Math.max(2, (points.length - 1) * samplesPerSegment + 1);
  const samples = curve.getSpacedPoints(count - 1);
  const positions = [];
  const uvs = [];
  const along = [];
  const indices = [];
  let distance = 0;
  const total = curve.getLength() || 1;
  for (let i = 0; i < samples.length; i += 1) {
    const point = samples[i];
    const prev = samples[Math.max(0, i - 1)];
    const next = samples[Math.min(samples.length - 1, i + 1)];
    const tx = next.x - prev.x;
    const tz = next.z - prev.z;
    const len = Math.hypot(tx, tz) || 1;
    const nx = -tz / len;
    const nz = tx / len;
    if (i > 0) distance += point.distanceTo(prev);
    const half = width / 2;
    positions.push(point.x + nx * half, height, point.z + nz * half, point.x - nx * half, height, point.z - nz * half);
    uvs.push(distance / total, 0, distance / total, 1);
    along.push(distance, distance);
    if (i < samples.length - 1) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("along", new THREE.Float32BufferAttribute(along, 1));
  geometry.setIndex(indices);
  geometry.computeBoundingSphere();
  return { geometry, curve, length: total, end: samples.at(-1), endTangent: samples.at(-1).clone().sub(samples.at(-2)).normalize() };
}

function endpointMarker(position, tangent, color, opacity, scale = 1) {
  const material = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -5,
  });
  // 终点圆环 + 中心点 + 方向箭头，合并为一个网格
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(0.95 * scale, 0);
  arrowShape.lineTo(0.55 * scale, 0.3 * scale);
  arrowShape.lineTo(0.55 * scale, -0.3 * scale);
  arrowShape.closePath();
  const arrow = new THREE.ShapeGeometry(arrowShape);
  arrow.rotateX(-Math.PI / 2);
  arrow.rotateY(Math.atan2(-tangent.z, tangent.x));
  const geometry = mergeGeometries([
    new THREE.RingGeometry(0.34 * scale, 0.5 * scale, 32).rotateX(-Math.PI / 2),
    new THREE.CircleGeometry(0.16 * scale, 20).rotateX(-Math.PI / 2),
    arrow,
  ]);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(position.x, 0.07, position.z);
  return mesh;
}

function timeTicks(curve, steps, stride, color, opacity) {
  // 每 stride 个预测步（通常 = 1 s）放一个刻度
  const positions = [];
  for (let step = stride; step < steps; step += stride) {
    positions.push(curve.getPoint(step / steps));
  }
  const geometry = new THREE.CircleGeometry(0.13, 14);
  geometry.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
  const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, positions.length));
  const matrix = new THREE.Matrix4();
  positions.forEach((point, index) => {
    matrix.makeTranslation(point.x, 0.075, point.z);
    mesh.setMatrixAt(index, matrix);
  });
  mesh.count = positions.length;
  mesh.userData.color = color;
  return mesh;
}

/**
 * 为单个主体构建历史 + 多模态预测图层。
 * @returns {{group, modes: Array, setTime(t), setHighlight(modeIndex), setShowAll(bool)}}
 */
export function buildAgentTrajectories({ agent, prediction, type, dt }) {
  const group = new THREE.Group();
  group.name = `trajectories-${agent.id}`;
  const typeColor = TYPE_COLORS[type];
  const history = agent.history.map((point) => worldFromPoint(point));
  const current = history.at(-1);
  const materials = [];

  // 历史
  if (history.length >= 2) {
    const historyRibbon = ribbonGeometry(history, type === "vehicle" ? 0.55 : 0.32, 0.045, 6);
    const material = ribbonMaterial({ color: "#d6dde0", opacity: 0.6, width: 0.5, fadeStart: 0.1, fadeEnd: 0.9 });
    const mesh = new THREE.Mesh(historyRibbon.geometry, material);
    mesh.renderOrder = 3;
    group.add(mesh);
    materials.push(material);

    const dotGeometry = new THREE.CircleGeometry(type === "vehicle" ? 0.16 : 0.1, 14);
    dotGeometry.rotateX(-Math.PI / 2);
    const dotMaterial = new THREE.MeshBasicMaterial({ color: typeColor, transparent: true, opacity: 0.9, depthWrite: false });
    const dots = new THREE.InstancedMesh(dotGeometry, dotMaterial, history.length);
    const matrix = new THREE.Matrix4();
    history.forEach((point, index) => {
      matrix.makeTranslation(point.x, 0.06, point.z);
      dots.setMatrixAt(index, matrix);
    });
    dots.renderOrder = 4;
    group.add(dots);
  }

  const modes = [];
  if (prediction) {
    const sorted = [...prediction.modes].sort((a, b) => a.rank - b.rank);
    const maxProbability = Math.max(...sorted.map((mode) => mode.probability), 1e-6);
    const stride = Math.max(1, Math.round(1 / dt));
    sorted.forEach((mode, rank) => {
      const points = [current, ...mode.trajectory.map((point) => worldFromPoint(point))];
      const relative = mode.probability / maxProbability;
      const baseWidth = type === "vehicle" ? 0.9 : 0.42;
      const width = baseWidth * (0.55 + 0.75 * relative) * (rank === 0 ? 1.15 : 1);
      const color = MODE_COLORS[rank % MODE_COLORS.length];
      const ribbon = ribbonGeometry(points, width, 0.05 + rank * 0.003);
      const opacity = rank === 0 ? 0.95 : 0.35 + 0.45 * relative;
      const material = ribbonMaterial({ color, opacity, flow: rank === 0 ? 1 : 0, width });
      const layer = new THREE.Group();
      const mesh = new THREE.Mesh(ribbon.geometry, material);
      mesh.renderOrder = 5 + (sorted.length - rank);
      layer.add(mesh);
      const marker = endpointMarker(ribbon.end, ribbon.endTangent, color, Math.min(1, opacity + 0.1), type === "vehicle" ? 1 : 0.7);
      marker.renderOrder = 20;
      layer.add(marker);
      const ticks = timeTicks(ribbon.curve, points.length - 1, stride, color, Math.min(0.9, opacity));
      ticks.renderOrder = 21;
      layer.add(ticks);
      group.add(layer);
      materials.push(material);
      modes.push({ ...mode, rank, color, layer, material, baseOpacity: opacity, end: ribbon.end });
    });
  }

  let showAll = true;
  let highlighted = 0;

  function applyVisibility() {
    modes.forEach((mode) => {
      mode.layer.visible = showAll || mode.rank === highlighted;
      mode.material.uniforms.uHighlight.value = mode.rank === highlighted ? 1 : 0;
      mode.material.uniforms.uFlow.value = mode.rank === highlighted ? 1 : 0;
      mode.material.uniforms.uOpacity.value = mode.rank === highlighted ? Math.max(0.9, mode.baseOpacity) : mode.baseOpacity * (showAll ? 1 : 0.6);
    });
  }
  applyVisibility();

  return {
    group,
    modes,
    setTime(time) {
      materials.forEach((material) => {
        material.uniforms.uTime.value = time;
      });
    },
    setHighlight(rank) {
      highlighted = rank;
      applyVisibility();
    },
    setShowAll(value) {
      showAll = value;
      applyVisibility();
    },
  };
}
