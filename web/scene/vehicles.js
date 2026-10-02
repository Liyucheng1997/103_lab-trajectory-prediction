import * as THREE from "three";
import { clamp, mergeByMaterial, pick, seededRandom, shared, smoothstep } from "./common.js";
import { beamTexture, plateTexture, radialTexture } from "./textures.js";

/*
 * 程序化车辆模型
 * --------------
 * 车身由侧视轮廓（Shape）沿车宽方向挤出，再对顶部做“内倾”（tumblehome）
 * 与车头车尾的平面收窄，得到接近真实的车身体量；侧窗、前后挡风玻璃、
 * 车灯、车牌、后视镜、门缝、轮毂与刹车卡钳等均为独立部件。
 *
 * 局部坐标：+X 车头，+Y 向上，+Z 车辆右侧。原点位于后轴与前轴中点的地面投影处。
 */

const BEVEL_SIZE = 0.05;
const BEVEL_THICKNESS = 0.07;

// 侧视轮廓：从车尾底部开始，越过车顶，到车头底部。单位 m。
export const VEHICLE_SPECS = {
  sedan: {
    label: "轿车",
    width: 1.86,
    wheelRadius: 0.33,
    wheels: [1.42, -1.4],
    belt: 1.0,
    roof: 1.45,
    tumblehome: 0.17,
    taper: [0.1, 0.07],
    profile: [
      [-2.33, 0.24], [-2.38, 0.45], [-2.37, 0.72], [-2.3, 0.92], [-2.0, 0.99], [-1.55, 1.02],
      [-0.95, 1.38], [-0.55, 1.44], [0.25, 1.45], [0.55, 1.4], [1.3, 1.02], [1.8, 0.94],
      [2.2, 0.85], [2.36, 0.7], [2.4, 0.5], [2.36, 0.26],
    ],
    sideWindow: [[-1.45, 1.05], [-0.95, 1.34], [-0.5, 1.39], [0.24, 1.4], [0.48, 1.35], [1.16, 1.05]],
    windshield: [[1.3, 1.02], [0.56, 1.4]],
    rearWindow: [[-1.55, 1.02], [-0.96, 1.38]],
    headY: 0.74,
    tailY: 0.86,
    pillars: [-0.36],
  },
  suv: {
    label: "SUV",
    width: 1.95,
    wheelRadius: 0.38,
    wheels: [1.44, -1.42],
    belt: 1.16,
    roof: 1.73,
    tumblehome: 0.12,
    taper: [0.09, 0.05],
    profile: [
      [-2.33, 0.3], [-2.4, 0.55], [-2.39, 0.95], [-2.31, 1.22], [-2.22, 1.62], [-1.95, 1.71],
      [0.35, 1.73], [0.66, 1.67], [1.46, 1.18], [1.95, 1.1], [2.28, 1.0], [2.4, 0.82],
      [2.41, 0.55], [2.35, 0.3],
    ],
    sideWindow: [[-2.14, 1.2], [-2.07, 1.6], [0.32, 1.64], [0.56, 1.59], [1.32, 1.2]],
    windshield: [[1.46, 1.18], [0.66, 1.67]],
    rearWindow: [[-2.31, 1.22], [-2.22, 1.62]],
    headY: 0.96,
    tailY: 1.1,
    pillars: [-0.25, -1.3],
    roofRails: true,
  },
  hatchback: {
    label: "两厢车",
    width: 1.8,
    wheelRadius: 0.32,
    wheels: [1.32, -1.28],
    belt: 1.02,
    roof: 1.48,
    tumblehome: 0.16,
    taper: [0.1, 0.06],
    profile: [
      [-2.05, 0.24], [-2.1, 0.48], [-2.08, 0.85], [-2.0, 1.12], [-1.85, 1.4], [-1.6, 1.47],
      [0.15, 1.48], [0.45, 1.42], [1.15, 1.0], [1.65, 0.9], [2.0, 0.8], [2.12, 0.62],
      [2.12, 0.42], [2.07, 0.24],
    ],
    sideWindow: [[-1.8, 1.06], [-1.64, 1.38], [0.12, 1.42], [0.38, 1.38], [1.0, 1.04]],
    windshield: [[1.15, 1.0], [0.45, 1.42]],
    rearWindow: [[-2.0, 1.12], [-1.85, 1.4]],
    headY: 0.78,
    tailY: 1.0,
    pillars: [-0.42],
  },
  mpv: {
    label: "MPV",
    width: 1.96,
    wheelRadius: 0.36,
    wheels: [1.52, -1.5],
    belt: 1.2,
    roof: 1.9,
    tumblehome: 0.08,
    taper: [0.08, 0.04],
    profile: [
      [-2.42, 0.28], [-2.48, 0.55], [-2.47, 1.2], [-2.43, 1.8], [-2.25, 1.89], [0.9, 1.9],
      [1.2, 1.83], [1.76, 1.2], [2.2, 1.05], [2.45, 0.86], [2.48, 0.55], [2.42, 0.28],
    ],
    sideWindow: [[-2.27, 1.22], [-2.23, 1.76], [0.88, 1.79], [1.12, 1.73], [1.62, 1.23]],
    windshield: [[1.76, 1.2], [1.2, 1.83]],
    rearWindow: [[-2.46, 1.25], [-2.42, 1.78]],
    headY: 0.98,
    tailY: 1.32,
    pillars: [0.1, -1.15],
  },
};

const PAINTS = [
  { name: "珠光白", color: 0xcfd3d6, metalness: 0.2, roughness: 0.3 },
  { name: "银灰", color: 0xa9b0b7, metalness: 0.72, roughness: 0.3 },
  { name: "曜石黑", color: 0x15181b, metalness: 0.5, roughness: 0.26 },
  { name: "深海蓝", color: 0x1f3a5f, metalness: 0.62, roughness: 0.3 },
  { name: "勃艮第红", color: 0x7c1620, metalness: 0.55, roughness: 0.3 },
  { name: "枪灰", color: 0x4c545c, metalness: 0.66, roughness: 0.32 },
  { name: "松石绿", color: 0x2d5a52, metalness: 0.55, roughness: 0.32 },
  { name: "香槟金", color: 0xb59a6d, metalness: 0.7, roughness: 0.3 },
];

const PLATE_PREFIX = ["京A", "沪B", "粤B", "苏E", "浙A", "川A"];
const PLATE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";

const materialCache = new Map();
function cachedMaterial(key, factory) {
  if (!materialCache.has(key)) materialCache.set(key, shared(factory()));
  return materialCache.get(key);
}

const sharedMaterials = {
  glass: () =>
    cachedMaterial("glass", () =>
      new THREE.MeshPhysicalMaterial({
        color: 0x070b0e,
        metalness: 0.0,
        roughness: 0.08,
        clearcoat: 0.5,
        clearcoatRoughness: 0.05,
        envMapIntensity: 0.75,
      }),
    ),
  trim: () => cachedMaterial("trim", () => new THREE.MeshStandardMaterial({ color: 0x15171a, roughness: 0.55, metalness: 0.2 })),
  gloss: () => cachedMaterial("gloss", () => new THREE.MeshStandardMaterial({ color: 0x0b0c0d, roughness: 0.2, metalness: 0.4 })),
  chrome: () => cachedMaterial("chrome", () => new THREE.MeshStandardMaterial({ color: 0xd8dde2, roughness: 0.12, metalness: 1 })),
  tire: () => cachedMaterial("tire", () => new THREE.MeshStandardMaterial({ color: 0x1a1b1c, roughness: 0.92, metalness: 0 })),
  rim: () => cachedMaterial("rim", () => new THREE.MeshStandardMaterial({ color: 0xa7adb3, roughness: 0.28, metalness: 0.9 })),
  rimDark: () => cachedMaterial("rim-dark", () => new THREE.MeshStandardMaterial({ color: 0x2b2f33, roughness: 0.4, metalness: 0.7 })),
  caliper: () => cachedMaterial("caliper", () => new THREE.MeshStandardMaterial({ color: 0xa3261e, roughness: 0.45, metalness: 0.3 })),
  contact: () =>
    cachedMaterial("contact", () =>
      new THREE.MeshBasicMaterial({
        map: radialTexture("rgba(0,0,0,0.78)", "rgba(0,0,0,0)"),
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    ),
  beam: () =>
    cachedMaterial("beam", () =>
      new THREE.MeshBasicMaterial({
        map: beamTexture(),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -3,
      }),
    ),
};

function paintMaterial(paint) {
  return cachedMaterial(`paint-${paint.color}`, () =>
    new THREE.MeshPhysicalMaterial({
      color: paint.color,
      metalness: paint.metalness,
      roughness: paint.roughness,
      clearcoat: 1,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.0,
    }),
  );
}

function shapeFromPoints(points) {
  const shape = new THREE.Shape();
  points.forEach(([x, y], index) => (index === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
  shape.closePath();
  return shape;
}

/** 车身轮廓 = 上部轮廓 + 带轮拱的底边。 */
function bodyShape(spec) {
  const { profile, wheels, wheelRadius } = spec;
  const front = profile.at(-1);
  const rear = profile[0];
  const arch = wheelRadius + 0.07;
  const shape = new THREE.Shape();
  shape.moveTo(rear[0], rear[1]);
  profile.slice(1).forEach(([x, y]) => shape.lineTo(x, y));
  const bottom = front[1];
  const [frontWheel, rearWheel] = wheels;
  shape.lineTo(frontWheel + arch, bottom);
  shape.lineTo(frontWheel + arch, wheelRadius);
  shape.absarc(frontWheel, wheelRadius, arch, 0, Math.PI, false);
  shape.lineTo(frontWheel - arch, bottom);
  shape.lineTo(rearWheel + arch, bottom);
  shape.lineTo(rearWheel + arch, wheelRadius);
  shape.absarc(rearWheel, wheelRadius, arch, 0, Math.PI, false);
  shape.lineTo(rearWheel - arch, bottom);
  shape.closePath();
  return shape;
}

/** 某高度处车身最前/最后的 x（用于安放车灯、车牌、格栅）。 */
function profileXAt(spec, y, side) {
  const points = spec.profile;
  let best = side > 0 ? -Infinity : Infinity;
  for (let i = 0; i < points.length - 1; i += 1) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[i + 1];
    if ((y - y0) * (y - y1) > 0 || y0 === y1) continue;
    const x = x0 + ((y - y0) / (y1 - y0)) * (x1 - x0);
    best = side > 0 ? Math.max(best, x) : Math.min(best, x);
  }
  if (!Number.isFinite(best)) {
    const xs = points.map((point) => point[0]);
    best = side > 0 ? Math.max(...xs) : Math.min(...xs);
  }
  return best + side * BEVEL_SIZE;
}

function halfWidthAt(spec, y) {
  return (spec.width / 2) * (1 - spec.tumblehome * smoothstep(spec.belt, spec.roof, y));
}

/** 顶部内倾 + 首尾平面收窄。 */
function sculpt(geometry, spec) {
  const position = geometry.attributes.position;
  const xs = spec.profile.map((point) => point[0]);
  const frontX = Math.max(...xs);
  const rearX = Math.min(...xs);
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const y = position.getY(i);
    let factor = 1 - spec.tumblehome * smoothstep(spec.belt, spec.roof, y);
    if (x > 0) factor *= 1 - spec.taper[0] * smoothstep(frontX - 0.65, frontX + 0.05, x);
    else factor *= 1 - spec.taper[1] * smoothstep(-rearX - 0.5, -rearX + 0.05, -x);
    position.setZ(i, position.getZ(i) * factor);
  }
  geometry.computeVertexNormals();
  return geometry;
}

function extrudeCentered(shape, width, bevel = true) {
  const depth = bevel ? width - BEVEL_THICKNESS * 2 : width;
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth,
    steps: 1,
    curveSegments: 14,
    bevelEnabled: bevel,
    bevelSize: BEVEL_SIZE,
    bevelThickness: BEVEL_THICKNESS,
    bevelSegments: 4,
  });
  geometry.translate(0, 0, -depth / 2);
  return geometry;
}

/** 前/后挡风玻璃：贴合车身斜面、上窄下宽的四边形。 */
function windscreen(spec, [bottom, top], material) {
  const dx = top[0] - bottom[0];
  const dy = top[1] - bottom[1];
  const length = Math.hypot(dx, dy);
  const sign = dx < 0 ? -1 : 1;
  const nx = (-dy / length) * sign;
  const ny = (dx / length) * sign;
  const offset = BEVEL_SIZE + 0.012;
  const inset = 0.04;
  const b = [bottom[0] + nx * offset + (dx / length) * inset, bottom[1] + ny * offset + (dy / length) * inset];
  const t = [top[0] + nx * offset - (dx / length) * inset, top[1] + ny * offset - (dy / length) * inset];
  const hb = halfWidthAt(spec, bottom[1]) * 0.9;
  const ht = halfWidthAt(spec, top[1]) * 0.86;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    "position",
    new THREE.Float32BufferAttribute(
      [b[0], b[1], -hb, b[0], b[1], hb, t[0], t[1], ht, t[0], t[1], -ht],
      3,
    ),
  );
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry, material);
}

function box(width, height, depth, material, x, y, z) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  mesh.position.set(x, y, z);
  return mesh;
}

function createWheel(spec, side) {
  const r = spec.wheelRadius;
  const pivot = new THREE.Group();
  let spinner = new THREE.Group();

  const tireProfile = [
    [0.66, -0.115], [0.88, -0.12], [0.97, -0.095], [1.0, -0.05], [1.0, 0.05],
    [0.97, 0.095], [0.88, 0.12], [0.66, 0.115],
  ].map(([radius, axial]) => new THREE.Vector2(radius * r, axial));
  const tireGeometry = new THREE.LatheGeometry(tireProfile, 36);
  tireGeometry.rotateX(Math.PI / 2);
  spinner.add(new THREE.Mesh(tireGeometry, sharedMaterials.tire()));

  const rimRadius = r * 0.66;
  const rimGeometry = new THREE.CylinderGeometry(rimRadius, rimRadius, 0.2, 28, 1, true);
  rimGeometry.rotateX(Math.PI / 2);
  spinner.add(new THREE.Mesh(rimGeometry, sharedMaterials.rimDark()));

  const faceGeometry = new THREE.RingGeometry(rimRadius * 0.82, rimRadius, 28);
  const face = new THREE.Mesh(faceGeometry, sharedMaterials.rim());
  face.position.z = 0.1;
  spinner.add(face);

  const spokeCount = 5;
  for (let i = 0; i < spokeCount; i += 1) {
    const spoke = new THREE.Mesh(new THREE.BoxGeometry(rimRadius * 0.95, 0.07, 0.035), sharedMaterials.rim());
    const angle = (i / spokeCount) * Math.PI * 2;
    spoke.position.set(Math.cos(angle) * rimRadius * 0.47, Math.sin(angle) * rimRadius * 0.47, 0.085);
    spoke.rotation.z = angle;
    spinner.add(spoke);
  }
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius * 0.24, rimRadius * 0.28, 0.06, 16), sharedMaterials.chrome());
  hub.rotation.x = Math.PI / 2;
  hub.position.z = 0.1;
  spinner.add(hub);
  spinner = mergeByMaterial(spinner);
  pivot.add(spinner);

  const disc = new THREE.Mesh(new THREE.CylinderGeometry(rimRadius * 0.78, rimRadius * 0.78, 0.03, 24), sharedMaterials.rimDark());
  disc.rotation.x = Math.PI / 2;
  disc.position.z = -0.02;
  pivot.add(disc);
  const caliper = box(0.12, rimRadius * 0.62, 0.07, sharedMaterials.caliper(), rimRadius * 0.55, 0.0, 0.035);
  caliper.position.applyAxisAngle(new THREE.Vector3(0, 0, 1), 0.5);
  pivot.add(caliper);

  // 左侧车轮镜像，使轮辐面朝外
  pivot.scale.z = side;
  return { pivot, spinner };
}

function randomPlate(random) {
  let text = pick(PLATE_PREFIX, random) + "·";
  for (let i = 0; i < 5; i += 1) text += PLATE_CHARS[Math.floor(random() * PLATE_CHARS.length)];
  return text;
}

/**
 * 创建一辆车。
 * @returns {{object: THREE.Group, spec, length, width, height, update: Function}}
 */
export function createVehicle({ seed = 1, kind, paintIndex, parked = false } = {}) {
  const random = seededRandom(seed);
  const kindKey = kind || pick(["sedan", "sedan", "suv", "suv", "hatchback", "mpv"], random);
  const spec = VEHICLE_SPECS[kindKey];
  const paint = PAINTS[paintIndex ?? Math.floor(random() * PAINTS.length)];
  const group = new THREE.Group();
  group.name = `vehicle-${kindKey}`;

  const body = new THREE.Mesh(sculpt(extrudeCentered(bodyShape(spec), spec.width), spec), paintMaterial(paint));
  group.add(body);

  // 侧窗：整块玻璃略宽于车身，从侧面露出；前后挡风单独贴合
  const glass = sharedMaterials.glass();
  const sideGlass = new THREE.Mesh(
    sculpt(extrudeCentered(shapeFromPoints(spec.sideWindow), spec.width + 0.024, false), spec),
    glass,
  );
  group.add(sideGlass);
  const screenGlass = cachedMaterial("glass-screen", () => {
    const material = glass.clone();
    material.side = THREE.DoubleSide;
    return material;
  });
  group.add(windscreen(spec, spec.windshield, screenGlass));
  group.add(windscreen(spec, spec.rearWindow, screenGlass));

  // 黑色 B/C 柱饰板
  const trim = sharedMaterials.trim();
  const gloss = sharedMaterials.gloss();
  spec.pillars.forEach((x) => {
    const y0 = spec.belt + 0.04;
    const y1 = spec.roof - 0.08;
    const height = y1 - y0;
    for (const side of [-1, 1]) {
      const pillar = box(0.09, height, 0.01, gloss, x, (y0 + y1) / 2, side * (halfWidthAt(spec, (y0 + y1) / 2) + 0.018));
      group.add(pillar);
    }
  });

  // 门缝与门把手
  const seamHeight = spec.belt - 0.38;
  const doorEdges = [spec.windshield[0][0] - 0.12, ...spec.pillars.slice(0, 1).map((x) => x - 0.02)];
  if (kindKey !== "hatchback") doorEdges.push(spec.rearWindow[0][0] + 0.3);
  doorEdges.forEach((x) => {
    for (const side of [-1, 1]) {
      group.add(box(0.012, seamHeight, 0.006, trim, x, 0.36 + seamHeight / 2, side * (spec.width / 2 + 0.002)));
    }
  });
  spec.pillars.slice(0, 1).forEach((x) => {
    for (const side of [-1, 1]) {
      group.add(box(0.2, 0.035, 0.03, sharedMaterials.chrome(), x + 0.45, spec.belt - 0.12, side * (spec.width / 2 + 0.012)));
      group.add(box(0.2, 0.035, 0.03, sharedMaterials.chrome(), x - 0.55, spec.belt - 0.12, side * (spec.width / 2 + 0.012)));
    }
  });

  // 下包围与侧裙
  const frontX = profileXAt(spec, spec.headY, 1);
  const rearX = profileXAt(spec, spec.tailY, -1);
  const lowY = spec.profile.at(-1)[1] + 0.09;
  for (const side of [-1, 1]) {
    const skirtLength = spec.wheels[0] - spec.wheels[1] - (spec.wheelRadius + 0.1) * 2;
    group.add(box(skirtLength, 0.1, 0.04, trim, (spec.wheels[0] + spec.wheels[1]) / 2, lowY, side * (spec.width / 2 - 0.005)));
  }
  const fx = (y) => profileXAt(spec, y, 1);
  const rx = (y) => profileXAt(spec, y, -1);
  group.add(box(0.06, 0.16, spec.width * 0.8, trim, fx(lowY + 0.05) - 0.015, lowY + 0.05, 0));
  group.add(box(0.06, 0.14, spec.width * 0.82, trim, rx(lowY + 0.05) + 0.015, lowY + 0.05, 0));

  // 前格栅
  const grilleY = spec.headY - 0.2;
  group.add(box(0.05, 0.2, spec.width * 0.46, gloss, fx(grilleY) - 0.012, grilleY, 0));

  // 车灯（每车独立材质，用于刹车灯/转向灯/夜间大灯控制）
  const headMaterial = new THREE.MeshStandardMaterial({ color: 0xf3f7ff, emissive: 0xeaf2ff, emissiveIntensity: 0.6, roughness: 0.1 });
  const tailMaterial = new THREE.MeshStandardMaterial({ color: 0x5a0a0a, emissive: 0xff1a12, emissiveIntensity: 0.5, roughness: 0.3 });
  const leftSignal = new THREE.MeshStandardMaterial({ color: 0x6b4a10, emissive: 0xffa21a, emissiveIntensity: 0, roughness: 0.3 });
  const rightSignal = leftSignal.clone();
  const lampYaw = 0.22;
  for (const side of [-1, 1]) {
    const z = side * (spec.width / 2 - 0.3);
    const head = box(0.08, 0.1, 0.42, headMaterial, frontX - 0.025, spec.headY, z);
    head.rotation.y = -side * lampYaw;
    group.add(head);
    const signal = box(0.07, 0.05, 0.16, side < 0 ? leftSignal : rightSignal, fx(spec.headY - 0.1) - 0.04, spec.headY - 0.1, side * (spec.width / 2 - 0.22));
    signal.rotation.y = -side * lampYaw * 1.6;
    group.add(signal);

    const tail = box(0.07, 0.11, 0.42, tailMaterial, rearX + 0.025, spec.tailY, z);
    tail.rotation.y = side * lampYaw;
    group.add(tail);
    const rearSignal = box(0.06, 0.05, 0.2, side < 0 ? leftSignal : rightSignal, rx(spec.tailY - 0.1) + 0.025, spec.tailY - 0.1, z);
    rearSignal.rotation.y = side * lampYaw;
    group.add(rearSignal);
  }
  group.add(box(0.04, 0.03, spec.width * 0.42, tailMaterial, rx(spec.tailY + 0.02) + 0.012, spec.tailY + 0.02, 0));

  // 车牌
  const plateMap = plateTexture(randomPlate(random));
  plateMap.userData.disposable = true;
  const plateMaterial = new THREE.MeshStandardMaterial({ map: plateMap, roughness: 0.4, metalness: 0.2 });
  const plateGeometry = new THREE.PlaneGeometry(0.44, 0.14);
  const frontPlate = new THREE.Mesh(plateGeometry, plateMaterial);
  frontPlate.position.set(fx(lowY + 0.24) + 0.006, lowY + 0.24, 0);
  frontPlate.rotation.y = Math.PI / 2;
  const rearPlateY = spec.tailY - 0.3;
  const rearPlate = new THREE.Mesh(plateGeometry, plateMaterial);
  rearPlate.position.set(rx(rearPlateY) - 0.006, rearPlateY, 0);
  rearPlate.rotation.y = -Math.PI / 2;
  group.add(frontPlate, rearPlate);

  // 后视镜
  const mirrorX = spec.windshield[0][0] - 0.12;
  const mirrorY = spec.belt + 0.1;
  for (const side of [-1, 1]) {
    const arm = box(0.08, 0.04, 0.1, trim, mirrorX, mirrorY - 0.02, side * (spec.width / 2 + 0.03));
    const housing = box(0.12, 0.13, 0.2, paintMaterial(paint), mirrorX - 0.02, mirrorY, side * (spec.width / 2 + 0.13));
    group.add(arm, housing);
  }

  // 车顶附件
  if (spec.roofRails) {
    for (const side of [-1, 1]) {
      group.add(box(1.7, 0.05, 0.05, sharedMaterials.chrome(), -0.75, spec.roof + 0.05, side * (halfWidthAt(spec, spec.roof) - 0.12)));
    }
  } else if (kindKey === "sedan") {
    const fin = box(0.16, 0.06, 0.05, gloss, -0.75, spec.roof - 0.02, 0);
    group.add(fin);
  }

  // 车轮
  const wheelZ = spec.width / 2 - 0.14;
  const wheels = [];
  const steerable = [];
  spec.wheels.forEach((x, axle) => {
    for (const side of [-1, 1]) {
      const wheel = createWheel(spec, side);
      wheel.pivot.position.set(x, spec.wheelRadius, side * wheelZ);
      wheel.pivot.userData.keep = true; // 车轮需要独立转动/转向，不参与合并
      group.add(wheel.pivot);
      wheels.push(wheel.spinner);
      if (axle === 0) steerable.push(wheel.pivot);
    }
  });

  group.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });

  // 接触阴影
  const xs = spec.profile.map((point) => point[0]);
  const length = Math.max(...xs) - Math.min(...xs) + BEVEL_SIZE * 2;
  const centerX = (Math.max(...xs) + Math.min(...xs)) / 2;
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(length * 1.18, spec.width * 1.45), sharedMaterials.contact());
  contact.rotation.x = -Math.PI / 2;
  contact.position.set(centerX, 0.025, 0);
  contact.renderOrder = 1;
  group.add(contact);

  // 夜间大灯光束（贴地加色混合，模拟照明而不额外增加实时光源）
  const beamGeometry = new THREE.PlaneGeometry(7, 18);
  beamGeometry.rotateX(-Math.PI / 2);
  beamGeometry.rotateY(Math.PI / 2);
  const beam = new THREE.Mesh(beamGeometry, sharedMaterials.beam());
  beam.position.set(frontX + 8.6, 0.035, 0);
  beam.renderOrder = 2;
  if (!parked) group.add(beam);
  if (parked) {
    headMaterial.emissiveIntensity = 0;
    tailMaterial.emissiveIntensity = 0;
  }

  const height = Math.max(...spec.profile.map((point) => point[1]));
  let wheelAngle = 0;

  // 车身静态部件按材质合并（约 50 个网格 → 十余个），车轮保持独立
  const object = mergeByMaterial(group);
  object.name = group.name;

  return {
    object,
    kind: kindKey,
    spec,
    paint: paint.name,
    length,
    width: spec.width,
    height,
    centerX,
    /**
     * @param {object} state distance: 本帧行驶距离 (m)；steer: 前轮转角 (rad)；
     *   braking: 是否制动；signal: -1 左转 / 0 / 1 右转；time: 秒；night: 0~1
     */
    update({ distance = 0, steer = 0, braking = false, signal = 0, time = 0, night = 0 }) {
      wheelAngle -= distance / spec.wheelRadius;
      wheels.forEach((wheel) => {
        wheel.rotation.z = wheelAngle;
      });
      steerable.forEach((pivot) => {
        pivot.rotation.y = clamp(steer, -0.6, 0.6);
      });
      headMaterial.emissiveIntensity = 0.5 + night * 3.2;
      tailMaterial.emissiveIntensity = braking ? 4.2 : 0.35 + night * 1.1;
      const blink = Math.sin(time * Math.PI * 2 * 1.5) > 0 ? 3.5 : 0;
      leftSignal.emissiveIntensity = signal < 0 ? blink : 0;
      rightSignal.emissiveIntensity = signal > 0 ? blink : 0;
    },
  };
}

export function setHeadlightBeams(night) {
  sharedMaterials.beam().opacity = night * 0.55;
}
