import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { groundRect, mergeByMaterial, seededRandom, shared, toWorld } from "./common.js";
import {
  asphaltTextures,
  concreteTexture,
  facadeTextures,
  grassTexture,
  manholeTexture,
  paintWearTexture,
  paverTexture,
  radialTexture,
  signTexture,
  speedLimitTexture,
  storefrontTexture,
} from "./textures.js";
import { createVehicle } from "./vehicles.js";

/*
 * 城市十字路口环境（全部程序化生成）
 * ----------------------------------
 * 双向四车道（车道宽 3.5 m），右侧通行；路缘石 + 圆角转弯半径；斑马线、停止线、
 * 导向箭头、左转待转导引线；带悬臂的信号灯与行人灯（相位循环）；路灯、行道树、
 * 公交站、限速牌、路名牌；四个街区的建筑群、口袋公园与停车场；远景天际线。
 *
 * 路网尺寸与合成数据保持一致：车辆在 |y| ≤ 7 m 的道路内行驶，人行横道位于 |s| ≈ 7~10 m。
 */

export const ROAD = {
  half: 7,
  lane: 3.5,
  curbHeight: 0.15,
  sidewalk: 5.2,
  cornerRadius: 3.5,
  crossNear: 6.7,
  crossFar: 10.1,
  stopLine: 10.9,
  extent: 320,
};

// 四个路口进口道：d 为由路口指向外侧的方向，p 为 d 左侧法向
const ARMS = [
  { key: "east", d: [1, 0], axis: "EW", name: "科技大道" },
  { key: "north", d: [0, 1], axis: "NS", name: "创新路" },
  { key: "west", d: [-1, 0], axis: "EW", name: "科技大道" },
  { key: "south", d: [0, -1], axis: "NS", name: "创新路" },
].map((arm) => ({ ...arm, p: [-arm.d[1], arm.d[0]], heading: Math.atan2(arm.d[1], arm.d[0]) }));

function armPoint(arm, s, q) {
  return [arm.d[0] * s + arm.p[0] * q, arm.d[1] * s + arm.p[1] * q];
}

/** 沿某进口道放置的地面矩形：s 为纵向中心，q 为横向中心。 */
function armRect(arm, s, q, length, width, height = 0.012) {
  const [x, y] = armPoint(arm, s, q);
  return groundRect(x, y, length, width, arm.heading, height);
}

function std(params) {
  return shared(new THREE.MeshStandardMaterial(params));
}

function boxMesh(size, material, position, rotationY = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
  mesh.position.copy(position);
  mesh.rotation.y = rotationY;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function cylinderMesh(radiusTop, radiusBottom, height, material, position, segments = 14) {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, segments), material);
  mesh.position.copy(position);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// --------------------------------------------------------------------------------------------
// 材质
// --------------------------------------------------------------------------------------------

function createMaterials() {
  const asphalt = asphaltTextures();
  asphalt.map.repeat.set(ROAD.extent / 4, ROAD.extent / 4);
  asphalt.roughnessMap.repeat.copy(asphalt.map.repeat);
  const paver = paverTexture();
  paver.repeat.set(0.25, 0.25);
  const concrete = concreteTexture();
  concrete.repeat.set(0.5, 0.5);
  const wear = paintWearTexture();

  return {
    asphalt: std({ map: asphalt.map, roughnessMap: asphalt.roughnessMap, roughness: 1, metalness: 0, color: 0xffffff }),
    asphaltLot: std({ map: asphalt.map.clone(), roughness: 0.95, color: 0xd2d4d6 }),
    ground: std({ color: 0x5f625d, roughness: 1 }),
    sidewalk: std({ map: paver, roughness: 0.92 }),
    curb: std({ map: concrete, color: 0xd8d6cf, roughness: 0.85 }),
    concrete: std({ map: concreteTexture(), color: 0xb7b4ac, roughness: 0.9 }),
    roof: std({ color: 0x6d6f70, roughness: 0.95 }),
    grass: std({ map: grassTexture(), roughness: 1 }),
    soil: std({ color: 0x3b2f25, roughness: 1 }),
    paintWhite: std({
      color: 0xeceee8,
      roughness: 0.55,
      alphaMap: wear,
      transparent: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
    paintYellow: std({
      color: 0xe7b53a,
      roughness: 0.55,
      alphaMap: wear,
      transparent: true,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
    }),
    tireWear: shared(
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.1, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 }),
    ),
    patch: std({ color: 0x2c2f31, roughness: 0.95, polygonOffset: true, polygonOffsetFactor: -1 }),
    manhole: std({ map: manholeTexture(), roughness: 0.6, metalness: 0.5, polygonOffset: true, polygonOffsetFactor: -2 }),
    grate: std({ color: 0x1b1c1d, roughness: 0.6, metalness: 0.6 }),
    poleMetal: std({ color: 0x3a3f44, roughness: 0.45, metalness: 0.7 }),
    galvanized: std({ color: 0x9aa1a6, roughness: 0.4, metalness: 0.85 }),
    darkMetal: std({ color: 0x1d2023, roughness: 0.5, metalness: 0.4 }),
    signalHousing: std({ color: 0x23272a, roughness: 0.55, metalness: 0.3 }),
    signalHousingDouble: std({ color: 0x23272a, roughness: 0.55, metalness: 0.3, side: THREE.DoubleSide }),
    bark: std({ color: 0x4a3a2c, roughness: 1 }),
    foliage: std({ color: 0xffffff, roughness: 0.9, flatShading: true }),
    glassClear: std({ color: 0x9fc3d1, roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.35 }),
    bench: std({ color: 0x8a5a36, roughness: 0.8 }),
    red: std({ color: 0xb3261e, roughness: 0.5, metalness: 0.2 }),
    bin: std({ color: 0x2e5f3e, roughness: 0.6, metalness: 0.3 }),
    bollard: std({ color: 0x2b2e31, roughness: 0.5, metalness: 0.5 }),
    stripe: std({ color: 0xf2c33d, roughness: 0.5 }),
    lampHead: std({ color: 0xe9eef2, emissive: 0xffe2b0, emissiveIntensity: 0.05, roughness: 0.3 }),
    lampPool: shared(
      new THREE.MeshBasicMaterial({
        map: radialTexture("rgba(255,214,150,1)", "rgba(255,214,150,0)"),
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        polygonOffset: true,
        polygonOffsetFactor: -6,
      }),
    ),
  };
}

// --------------------------------------------------------------------------------------------
// 路面、路缘石与人行道
// --------------------------------------------------------------------------------------------

function quadrantShape() {
  const { half, cornerRadius: r, extent } = ROAD;
  const shape = new THREE.Shape();
  shape.moveTo(half, half + r);
  shape.lineTo(half, extent);
  shape.lineTo(extent, extent);
  shape.lineTo(extent, half);
  shape.lineTo(half + r, half);
  shape.absarc(half + r, half + r, r, -Math.PI / 2, -Math.PI, true);
  return shape;
}

function buildGround(root, m) {
  const base = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400), m.ground);
  base.rotation.x = -Math.PI / 2;
  base.position.y = -0.05;
  base.receiveShadow = true;
  root.add(base);

  const road = new THREE.Mesh(new THREE.PlaneGeometry(ROAD.extent * 2, ROAD.extent * 2), m.asphalt);
  road.rotation.x = -Math.PI / 2;
  road.receiveShadow = true;
  road.userData.keep = true;
  root.add(road);

  const slabGeometry = new THREE.ExtrudeGeometry(quadrantShape(), {
    depth: ROAD.curbHeight,
    bevelEnabled: true,
    bevelThickness: 0.03,
    bevelSize: 0.03,
    bevelSegments: 2,
    curveSegments: 24,
  });
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const slab = new THREE.Mesh(slabGeometry, [m.sidewalk, m.curb]);
      slab.rotation.x = -Math.PI / 2;
      slab.scale.set(sx, sy, 1);
      slab.position.y = -0.03;
      slab.receiveShadow = true;
      slab.userData.keep = true;
      root.add(slab);
    }
  }
}

function crossArrowShape(branch) {
  // 局部坐标：+x 行驶方向，+y 左侧。总长约 6 m（城市道路导向箭头常用规格）
  const shapes = [];
  const straight = new THREE.Shape();
  straight.moveTo(-3, -0.15);
  straight.lineTo(1.1, -0.15);
  straight.lineTo(1.1, -0.5);
  straight.lineTo(3, 0);
  straight.lineTo(1.1, 0.5);
  straight.lineTo(1.1, 0.15);
  straight.lineTo(-3, 0.15);
  straight.closePath();
  shapes.push(straight);
  if (branch) {
    const s = branch === "left" ? 1 : -1;
    const turn = new THREE.Shape();
    const pts = [
      [-1.6, 0.1], [-1.0, 0.1], [-0.15, 0.85], [-0.15, 0.55], [0.75, 1.3], [-0.15, 2.05], [-0.15, 1.75], [-1.6, 0.55],
    ];
    pts.forEach(([x, y], i) => (i === 0 ? turn.moveTo(x, y * s) : turn.lineTo(x, y * s)));
    turn.closePath();
    shapes.push(turn);
  }
  return shapes;
}

function placedShapeGeometry(shapes, x, y, heading, height = 0.013) {
  const geometry = new THREE.ShapeGeometry(shapes);
  geometry.rotateX(-Math.PI / 2);
  geometry.rotateY(heading);
  geometry.translate(x, height, -y);
  return geometry;
}

function buildMarkings(root, m) {
  const white = [];
  const yellow = [];
  const wear = [];
  const end = ROAD.extent - 2;
  const { stopLine, crossNear, crossFar, half, lane, cornerRadius } = ROAD;
  const edgeStart = half + cornerRadius;

  ARMS.forEach((arm) => {
    const span = end - stopLine;
    const mid = (end + stopLine) / 2;
    // 中央双黄实线
    yellow.push(armRect(arm, mid, 0.17, span, 0.13), armRect(arm, mid, -0.17, span, 0.13));
    // 车道分界线：停止线后 30 m 为实线（禁止变道），其后为 4 m 线 + 6 m 间隔
    for (const q of [-lane, lane]) {
      white.push(armRect(arm, (stopLine + 30) / 2, q, 30 - stopLine, 0.14));
      for (let s = 32; s < end; s += 10) white.push(armRect(arm, s + 2, q, 4, 0.14));
    }
    // 道路边缘线
    for (const q of [-(half - 0.3), half - 0.3]) {
      white.push(armRect(arm, (edgeStart + end) / 2, q, end - edgeStart, 0.15));
    }
    // 停止线（仅进口道一侧）
    white.push(armRect(arm, stopLine + 0.2, half / 2 + 0.15, 0.4, half - 0.3));
    // 人行横道
    for (let q = -half + 0.75; q <= half - 0.6; q += 1.05) {
      white.push(armRect(arm, (crossNear + crossFar) / 2, q, crossFar - crossNear, 0.5));
    }
    // 导向箭头：内侧车道直左，外侧车道直右
    const inbound = arm.heading + Math.PI;
    for (const s of [17, 36]) {
      const [lx, ly] = armPoint(arm, s, lane / 2);
      white.push(placedShapeGeometry(crossArrowShape("left"), lx, ly, inbound));
      const [rx, ry] = armPoint(arm, s, lane * 1.5);
      white.push(placedShapeGeometry(crossArrowShape("right"), rx, ry, inbound));
    }
    // 轮迹磨损
    for (const q of [-5.25, -1.75, 1.75, 5.25]) {
      for (const offset of [-0.8, 0.8]) wear.push(armRect(arm, (stopLine + end) / 2, q + offset, end - stopLine, 0.55, 0.006));
    }
    // 左转导引虚线：从进口道内侧车道弧线连接到左侧出口道内侧车道
    const left = ARMS.find((other) => other.d[0] === -arm.p[0] && other.d[1] === -arm.p[1]);
    const a = armPoint(arm, stopLine, lane / 2);
    const b = armPoint(left, stopLine, -lane / 2);
    const along = (b[0] - a[0]) * -arm.d[0] + (b[1] - a[1]) * -arm.d[1];
    const c = [a[0] - arm.d[0] * along, a[1] - arm.d[1] * along];
    const curve = new THREE.QuadraticBezierCurve(new THREE.Vector2(...a), new THREE.Vector2(...c), new THREE.Vector2(...b));
    const samples = curve.getSpacedPoints(14);
    for (let i = 0; i < samples.length - 1; i += 2) {
      const p0 = samples[i];
      const p1 = samples[i + 1];
      const heading = Math.atan2(p1.y - p0.y, p1.x - p0.x);
      white.push(groundRect((p0.x + p1.x) / 2, (p0.y + p1.y) / 2, p0.distanceTo(p1), 0.14, heading, 0.012));
    }
  });

  const whiteMesh = new THREE.Mesh(mergeGeometries(white), m.paintWhite);
  const yellowMesh = new THREE.Mesh(mergeGeometries(yellow), m.paintYellow);
  const wearMesh = new THREE.Mesh(mergeGeometries(wear), m.tireWear);
  [whiteMesh, yellowMesh, wearMesh].forEach((mesh) => {
    mesh.receiveShadow = true;
    mesh.renderOrder = 1;
    root.add(mesh);
  });

  // 修补块、井盖、雨水箅
  const random = seededRandom(97);
  const patches = [];
  for (let i = 0; i < 16; i += 1) {
    const arm = ARMS[i % 4];
    const s = 18 + random() * 120;
    const q = (random() - 0.5) * 12;
    patches.push(armRect(arm, s, q, 1.5 + random() * 3, 1 + random() * 2, 0.004));
  }
  const patchMesh = new THREE.Mesh(mergeGeometries(patches), m.patch);
  patchMesh.receiveShadow = true;
  root.add(patchMesh);

  const manholes = [];
  [[2.2, 1.75], [-3.4, -5.0], [1.0, 3.0]].forEach(([dx, dy], index) => {
    const geometry = new THREE.CircleGeometry(0.42, 28);
    geometry.rotateX(-Math.PI / 2);
    geometry.translate(dx, 0.008, -dy);
    manholes.push(geometry);
    ARMS.forEach((arm, k) => {
      const [x, y] = armPoint(arm, 24 + index * 31 + k * 4, index % 2 ? 1.75 : -5.25);
      const g = new THREE.CircleGeometry(0.42, 28);
      g.rotateX(-Math.PI / 2);
      g.translate(x, 0.008, -y);
      manholes.push(g);
    });
  });
  const manholeMesh = new THREE.Mesh(mergeGeometries(manholes), m.manhole);
  manholeMesh.receiveShadow = true;
  root.add(manholeMesh);

  ARMS.forEach((arm) => {
    for (let s = 16; s < 150; s += 28) {
      for (const q of [-(half - 0.35), half - 0.35]) {
        const [x, y] = armPoint(arm, s, q);
        root.add(boxMesh([0.9, 0.03, 0.45], m.grate, toWorld(x, y, 0.01), arm.heading));
      }
    }
  });
}

// --------------------------------------------------------------------------------------------
// 交通信号灯
// --------------------------------------------------------------------------------------------

function lampMaterials() {
  const make = (color) =>
    new THREE.MeshStandardMaterial({ color: new THREE.Color(color).multiplyScalar(0.25), emissive: color, emissiveIntensity: 0.06, roughness: 0.25 });
  return {
    EW: { red: make(0xff2d1f), yellow: make(0xffb11a), green: make(0x22e07a), walk: make(0x9dffd0), stop: make(0xff7a1a) },
    NS: { red: make(0xff2d1f), yellow: make(0xffb11a), green: make(0x22e07a), walk: make(0x9dffd0), stop: make(0xff7a1a) },
  };
}

function signalHead(m, lamps) {
  const head = new THREE.Group();
  head.add(boxMesh([0.32, 1.02, 0.36], m.signalHousing, new THREE.Vector3(0, 0, 0)));
  const back = boxMesh([0.04, 1.3, 0.62], m.darkMetal, new THREE.Vector3(-0.18, 0, 0));
  head.add(back);
  [lamps.red, lamps.yellow, lamps.green].forEach((material, index) => {
    const y = 0.32 - index * 0.32;
    const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.03, 24), material);
    lens.rotation.z = Math.PI / 2;
    lens.position.set(0.17, y, 0);
    head.add(lens);
    // 半圆遮光罩：开口半圆柱，轴线沿 +X，罩在灯面上方
    const visor = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 0.22, 20, 1, true, 0, Math.PI), m.signalHousingDouble);
    visor.rotation.z = Math.PI / 2;
    visor.position.set(0.28, y + 0.01, 0);
    head.add(visor);
  });
  return head;
}

function pedestrianHead(m, lamps) {
  const head = new THREE.Group();
  head.add(boxMesh([0.26, 0.6, 0.34], m.signalHousing, new THREE.Vector3()));
  const stop = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.22), lamps.stop);
  stop.rotation.y = Math.PI / 2;
  stop.position.set(0.135, 0.13, 0);
  const walk = new THREE.Mesh(new THREE.PlaneGeometry(0.26, 0.22), lamps.walk);
  walk.rotation.y = Math.PI / 2;
  walk.position.set(0.135, -0.13, 0);
  head.add(stop, walk);
  return head;
}

function buildSignals(root, m) {
  const lamps = lampMaterials();
  const { half, lane } = ROAD;
  const corner = half + 4.9;
  const armHeight = 6.4;

  ARMS.forEach((arm) => {
    // 该进口道车流看到的是路口对侧（远端）右手边的信号灯
    const far = { d: [-arm.d[0], -arm.d[1]], p: arm.p };
    const [px, py] = [far.d[0] * corner + far.p[0] * corner, far.d[1] * corner + far.p[1] * corner];
    const group = new THREE.Group();
    group.position.copy(toWorld(px, py));
    root.add(group);

    const facing = arm.heading; // 灯面朝向来车
    const toRoad = Math.atan2(-arm.p[1], -arm.p[0]);
    group.add(cylinderMesh(0.22, 0.28, 0.4, m.concrete, new THREE.Vector3(0, 0.2, 0), 16));
    group.add(cylinderMesh(0.13, 0.17, armHeight + 0.6, m.galvanized, new THREE.Vector3(0, (armHeight + 0.6) / 2, 0)));

    const armLength = corner - lane / 2 + 1.2;
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, armLength, 10), m.galvanized);
    mast.rotation.z = Math.PI / 2;
    mast.position.set(armLength / 2, 0, 0);
    const mastPivot = new THREE.Group();
    mastPivot.position.y = armHeight;
    mastPivot.rotation.y = toRoad;
    mastPivot.add(mast);
    // 斜拉杆
    const brace = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 3.2, 6), m.galvanized);
    brace.rotation.z = Math.PI / 2 - 0.36;
    brace.position.set(1.5, 0.55, 0);
    mastPivot.add(brace);
    group.add(mastPivot);

    // 悬臂上的两组机动车信号灯，对准两条进口车道
    [lane * 0.5, lane * 1.5].forEach((q) => {
      const distance = corner - q;
      const head = signalHead(m, lamps[arm.axis]);
      const offset = new THREE.Vector3(distance, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), toRoad);
      head.position.set(offset.x, armHeight - 0.75, offset.z);
      head.rotation.y = facing;
      group.add(head);
      const hanger = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.3, 6), m.darkMetal);
      hanger.position.set(offset.x, armHeight - 0.15, offset.z);
      group.add(hanger);
    });
    // 立柱侧装信号灯
    const sideHead = signalHead(m, lamps[arm.axis]);
    sideHead.scale.setScalar(0.85);
    sideHead.position.set(...new THREE.Vector3(0.38, 3.4, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), facing).toArray());
    sideHead.rotation.y = facing;
    group.add(sideHead);

    // 路名牌
    const nameSign = new THREE.Mesh(
      new THREE.PlaneGeometry(2.6, 0.62),
      std({ map: signTexture([arm.name], { background: "#1d4f91" }), roughness: 0.5, side: THREE.DoubleSide }),
    );
    const signOffset = new THREE.Vector3(corner - lane * 2.5, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), toRoad);
    nameSign.position.set(signOffset.x, armHeight + 0.55, signOffset.z);
    nameSign.rotation.y = toRoad;
    nameSign.castShadow = true;
    group.add(nameSign);

    // 行人信号灯：面向两条人行横道的对岸
    const crossAxisP = Math.abs(arm.p[0]) > 0.5 ? "EW" : "NS";
    const pedFacingAcross = Math.atan2(-arm.p[1], -arm.p[0]);
    const pedFacingAlong = Math.atan2(arm.d[1], arm.d[0]);
    [
      [pedFacingAcross, crossAxisP],
      [pedFacingAlong, arm.axis],
    ].forEach(([angle, axis]) => {
      const head = pedestrianHead(m, lamps[axis]);
      const offset = new THREE.Vector3(0.3, 0, 0).applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
      head.position.set(offset.x, 2.7, offset.z);
      head.rotation.y = angle;
      group.add(head);
    });
    // 行人过街按钮
    group.add(boxMesh([0.12, 0.2, 0.1], m.stripe, new THREE.Vector3(0.16, 1.15, 0.08)));
  });

  // 信号机柜
  root.add(boxMesh([0.9, 1.5, 0.6], m.galvanized, toWorld(13.8, 9.6, 0.9)));
  root.add(boxMesh([1.1, 0.15, 0.8], m.concrete, toWorld(13.8, 9.6, 0.22)));

  return lamps;
}

/** 两相位定时信号：EW 绿 11 s → 黄 3 s → 全红 1 s → NS 绿 11 s → 黄 3 s → 全红 1 s。 */
export function signalState(time) {
  const cycle = 30;
  const t = ((time % cycle) + cycle) % cycle;
  const phase = (start) => {
    const local = t - start;
    if (local >= 0 && local < 11) return { car: "green", walk: local < 8 ? "walk" : Math.floor(local * 2) % 2 ? "walk" : "off" };
    if (local >= 11 && local < 14) return { car: "yellow", walk: "stop" };
    return { car: "red", walk: "stop" };
  };
  return { EW: phase(0), NS: phase(15) };
}

function applySignals(lamps, time, night) {
  const state = signalState(time);
  const on = 4.5 + night * 1.5;
  const off = 0.04;
  for (const axis of ["EW", "NS"]) {
    const set = lamps[axis];
    const { car, walk } = state[axis];
    set.red.emissiveIntensity = car === "red" ? on : off;
    set.yellow.emissiveIntensity = car === "yellow" ? on : off;
    set.green.emissiveIntensity = car === "green" ? on : off;
    set.walk.emissiveIntensity = walk === "walk" ? on * 0.8 : off;
    set.stop.emissiveIntensity = walk === "stop" ? on * 0.8 : off;
  }
  return state;
}

// --------------------------------------------------------------------------------------------
// 路灯、行道树与街道设施
// --------------------------------------------------------------------------------------------

function streetLampGeometries() {
  const pole = new THREE.CylinderGeometry(0.09, 0.15, 9, 10);
  pole.translate(0, 4.5, 0);
  const base = new THREE.CylinderGeometry(0.22, 0.26, 0.6, 12);
  base.translate(0, 0.3, 0);
  const arm = new THREE.CylinderGeometry(0.05, 0.07, 2.4, 8);
  arm.rotateZ(Math.PI / 2 - 0.12);
  arm.translate(1.1, 8.95, 0);
  const housing = new THREE.CylinderGeometry(0.2, 0.32, 0.24, 14);
  housing.scale(1.6, 1, 1);
  housing.translate(2.35, 9.08, 0);
  const lens = new THREE.CylinderGeometry(0.28, 0.28, 0.04, 14);
  lens.scale(1.5, 1, 0.9);
  lens.translate(2.35, 8.95, 0);
  return { body: mergeGeometries([pole, base, arm, housing]), lens };
}

function buildStreetFurniture(root, m, nightTargets) {
  const { half, sidewalk } = ROAD;
  const lampSlots = [];
  const treeSlots = [];
  ARMS.forEach((arm) => {
    for (const side of [-1, 1]) {
      for (let s = 20; s < 200; s += 26) lampSlots.push({ arm, s, q: side * (half + 0.65), side });
      for (let s = 15.5; s < 200; s += 13) {
        if (arm.key === "east" && side === 1 && s > 30 && s < 52) continue; // 公交站
        treeSlots.push({ arm, s, q: side * (half + sidewalk - 1.6) });
      }
    }
  });

  // 路灯（实例化）
  const lampGeometry = streetLampGeometries();
  const lampBodies = new THREE.InstancedMesh(lampGeometry.body, m.poleMetal, lampSlots.length);
  const lampLenses = new THREE.InstancedMesh(lampGeometry.lens, m.lampHead, lampSlots.length);
  const poolGeometry = new THREE.PlaneGeometry(1, 1);
  poolGeometry.rotateX(-Math.PI / 2);
  const pools = new THREE.InstancedMesh(poolGeometry, m.lampPool, lampSlots.length);
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  lampSlots.forEach(({ arm, s, q, side }, index) => {
    const [x, y] = armPoint(arm, s, q);
    const toward = Math.atan2(-arm.p[1] * side, -arm.p[0] * side);
    quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), toward);
    matrix.compose(toWorld(x, y, 0.15), quaternion, new THREE.Vector3(1, 1, 1));
    lampBodies.setMatrixAt(index, matrix);
    lampLenses.setMatrixAt(index, matrix);
    const [lx, ly] = armPoint(arm, s, q - side * 2.6);
    matrix.compose(toWorld(lx, ly, 0.03), new THREE.Quaternion(), new THREE.Vector3(15, 1, 15));
    pools.setMatrixAt(index, matrix);
  });
  lampBodies.castShadow = true;
  lampBodies.receiveShadow = true;
  pools.renderOrder = 2;
  root.add(lampBodies, lampLenses, pools);
  nightTargets.lampPool = m.lampPool;
  nightTargets.lampHead = m.lampHead;

  buildTrees(root, m, treeSlots.map(({ arm, s, q }) => armPoint(arm, s, q)), 131, true);

  // 转角护栏桩
  const bollardSpots = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const cx = sx * (half + ROAD.cornerRadius);
      const cy = sy * (half + ROAD.cornerRadius);
      for (let k = 1; k < 6; k += 1) {
        const a = Math.atan2(-sy, -sx) + ((k - 3) / 5) * (Math.PI / 2) * 0.9;
        bollardSpots.push([cx + Math.cos(a) * (ROAD.cornerRadius - 0.45), cy + Math.sin(a) * (ROAD.cornerRadius - 0.45)]);
      }
    }
  }
  const bollardGeometry = mergeGeometries([
    new THREE.CylinderGeometry(0.1, 0.11, 0.9, 12).translate(0, 0.45, 0),
    new THREE.SphereGeometry(0.1, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 0.9, 0),
  ]);
  const bollards = new THREE.InstancedMesh(bollardGeometry, m.bollard, bollardSpots.length);
  const bandGeometry = new THREE.CylinderGeometry(0.112, 0.112, 0.08, 12).translate(0, 0.72, 0);
  const bands = new THREE.InstancedMesh(bandGeometry, m.stripe, bollardSpots.length);
  bollardSpots.forEach(([x, y], index) => {
    matrix.makeTranslation(x, 0.15, -y);
    bollards.setMatrixAt(index, matrix);
    bands.setMatrixAt(index, matrix);
  });
  bollards.castShadow = true;
  root.add(bollards, bands);

  // 公交站（东进口北侧）
  const east = ARMS[0];
  const stop = new THREE.Group();
  const [bx, by] = armPoint(east, 41, half + 3.4);
  stop.position.copy(toWorld(bx, by, 0.15));
  const stopLength = 9;
  stop.add(boxMesh([stopLength, 0.12, 2.2], m.galvanized, new THREE.Vector3(0, 2.75, -0.15)));
  for (const x of [-stopLength / 2 + 0.2, 0, stopLength / 2 - 0.2]) {
    stop.add(boxMesh([0.12, 2.7, 0.12], m.poleMetal, new THREE.Vector3(x, 1.35, -1.05)));
  }
  const back = new THREE.Mesh(new THREE.BoxGeometry(stopLength - 0.4, 2.0, 0.04), m.glassClear);
  back.position.set(0, 1.35, -1.05);
  stop.add(back);
  stop.add(boxMesh([3.6, 0.08, 0.5], m.bench, new THREE.Vector3(-1.5, 0.5, -0.65)));
  stop.add(boxMesh([3.6, 0.5, 0.06], m.bench, new THREE.Vector3(-1.5, 0.78, -0.88)));
  const adPanel = new THREE.Mesh(
    new THREE.BoxGeometry(1.3, 1.9, 0.18),
    std({ map: signTexture(["城市轨迹预测", "Trajectory Lab"], { background: "#0f6d7a", width: 256, height: 384 }), emissive: 0xffffff, emissiveIntensity: 0.1, roughness: 0.4 }),
  );
  adPanel.position.set(stopLength / 2 - 0.9, 1.25, -1.0);
  stop.add(adPanel);
  nightTargets.adPanel = adPanel.material;
  const busSign = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.7), std({ map: signTexture(["公交站", "科技园"], { background: "#0d5aa7", width: 256, height: 128 }), side: THREE.DoubleSide }));
  busSign.position.set(-stopLength / 2 - 0.8, 2.6, 0.4);
  busSign.rotation.y = Math.PI / 2;
  stop.add(cylinderMesh(0.05, 0.05, 2.9, m.galvanized, new THREE.Vector3(-stopLength / 2 - 0.8, 1.45, 0.4), 8));
  stop.add(busSign);
  stop.rotation.y = east.heading;
  root.add(stop);
  // 公交港湾标线
  const bay = [];
  for (let s = 34; s <= 50; s += 2) bay.push(armRect(east, s, half - 1.6, 1.0, 0.12));
  const bayMesh = new THREE.Mesh(mergeGeometries(bay), m.paintYellow);
  bayMesh.renderOrder = 1;
  root.add(bayMesh);

  // 限速牌（出口道右侧，面向驶离路口的车辆）
  ARMS.forEach((arm) => {
    const [x, y] = armPoint(arm, 52, -(half + 0.7));
    const post = cylinderMesh(0.05, 0.05, 2.8, m.galvanized, toWorld(x, y, 1.55), 8);
    root.add(post);
    const sign = new THREE.Mesh(
      new THREE.CircleGeometry(0.42, 32),
      std({ map: speedLimitTexture(50), roughness: 0.4, transparent: true, side: THREE.DoubleSide }),
    );
    sign.position.copy(toWorld(x, y, 2.75));
    sign.rotation.y = arm.heading + Math.PI / 2 + Math.PI;
    sign.castShadow = true;
    root.add(sign);
  });

  // 消防栓与垃圾桶
  [[9.6, 15.5], [-15.5, -9.8], [-9.6, 22], [17, -9.6]].forEach(([x, y]) => {
    root.add(cylinderMesh(0.14, 0.16, 0.7, m.red, toWorld(x, y, 0.5), 12));
    root.add(cylinderMesh(0.17, 0.17, 0.08, m.red, toWorld(x, y, 0.82), 12));
    const nozzle = cylinderMesh(0.05, 0.05, 0.4, m.red, toWorld(x, y, 0.55), 6);
    nozzle.rotation.z = Math.PI / 2;
    root.add(nozzle);
  });
  [[10.4, 26], [-26, 10.4], [-10.4, -26], [26, -10.4], [11, 46]].forEach(([x, y]) => {
    root.add(cylinderMesh(0.3, 0.26, 0.95, m.bin, toWorld(x, y, 0.62), 14));
    root.add(cylinderMesh(0.32, 0.32, 0.06, m.darkMetal, toWorld(x, y, 1.12), 14));
  });
}

function buildTrees(root, m, positions, seed, withPits) {
  const random = seededRandom(seed);
  const trunkGeometry = new THREE.CylinderGeometry(0.12, 0.19, 1, 8);
  trunkGeometry.translate(0, 0.5, 0);
  const foliageGeometry = new THREE.IcosahedronGeometry(1, 1);
  const trunks = new THREE.InstancedMesh(trunkGeometry, m.bark, positions.length);
  const foliage = new THREE.InstancedMesh(foliageGeometry, m.foliage, positions.length * 4);
  const pits = withPits ? new THREE.InstancedMesh(new THREE.BoxGeometry(1.4, 0.04, 1.4), m.grate, positions.length) : null;
  const matrix = new THREE.Matrix4();
  const quaternion = new THREE.Quaternion();
  const color = new THREE.Color();
  let leaf = 0;
  positions.forEach(([x, y], index) => {
    const height = 3.2 + random() * 1.6;
    const spread = 1.8 + random() * 0.9;
    matrix.compose(toWorld(x, y, 0.15), quaternion.identity(), new THREE.Vector3(1, height, 1));
    trunks.setMatrixAt(index, matrix);
    pits?.setMatrixAt(index, new THREE.Matrix4().makeTranslation(x, 0.16, -y));
    const hue = 0.24 + random() * 0.07;
    for (let k = 0; k < 4; k += 1) {
      const angle = random() * Math.PI * 2;
      const r = k === 0 ? 0 : spread * 0.55;
      const s = k === 0 ? spread : spread * (0.6 + random() * 0.3);
      quaternion.setFromEuler(new THREE.Euler(random(), random() * 6, random()));
      matrix.compose(
        toWorld(x + Math.cos(angle) * r, y + Math.sin(angle) * r, height + 0.4 + (k === 0 ? spread * 0.35 : random() * spread * 0.6)),
        quaternion,
        new THREE.Vector3(s, s * 0.85, s),
      );
      foliage.setMatrixAt(leaf, matrix);
      color.setHSL(hue, 0.38 + random() * 0.18, 0.15 + random() * 0.08);
      foliage.setColorAt(leaf, color);
      leaf += 1;
    }
  });
  trunks.castShadow = true;
  foliage.castShadow = true;
  foliage.receiveShadow = true;
  root.add(trunks, foliage);
  if (pits) root.add(pits);
}

// --------------------------------------------------------------------------------------------
// 建筑与街区
// --------------------------------------------------------------------------------------------

const BUILDINGS = [
  // 东北：商务区
  { x: [15, 36], y: [15, 34], h: 46, style: "glass", store: true },
  { x: [41, 72], y: [15, 30], h: 28, style: "concrete", store: true },
  { x: [15, 32], y: [40, 68], h: 34, style: "glass", store: false },
  { x: [38, 72], y: [36, 68], h: 20, style: "concrete", store: false },
  // 西北：住宅
  { x: [-38, -15], y: [16, 28], h: 18, style: "brick", store: true },
  { x: [-72, -44], y: [15, 30], h: 24, style: "brick", store: true },
  { x: [-34, -15], y: [34, 62], h: 27, style: "brick", store: false },
  { x: [-72, -40], y: [36, 66], h: 15, style: "concrete", store: false },
  // 西南：公园 + 商业
  { x: [-72, -46], y: [-30, -15], h: 12, style: "concrete", store: true },
  { x: [-72, -46], y: [-66, -36], h: 22, style: "brick", store: false },
  { x: [-40, -16], y: [-68, -48], h: 30, style: "glass", store: false },
  // 东南：停车场 + 超市
  { x: [51, 74], y: [-40, -15], h: 9, style: "concrete", store: true },
  { x: [15, 45], y: [-72, -54], h: 20, style: "concrete", store: false },
  { x: [51, 74], y: [-72, -46], h: 36, style: "glass", store: false },
];

function facadeMaterial(style, width, height, floorHeight, bay) {
  const textures = facadeTextures(style);
  const map = textures.map.clone();
  const emissiveMap = textures.emissiveMap.clone();
  const repeat = new THREE.Vector2(width / bay / 8, height / floorHeight / 8);
  map.repeat.copy(repeat);
  emissiveMap.repeat.copy(repeat);
  map.needsUpdate = true;
  emissiveMap.needsUpdate = true;
  return new THREE.MeshStandardMaterial({
    map,
    emissiveMap,
    emissive: 0xffffff,
    emissiveIntensity: 0,
    roughness: style === "glass" ? 0.22 : 0.85,
    metalness: style === "glass" ? 0.55 : 0.05,
    envMapIntensity: style === "glass" ? 1.4 : 0.6,
  });
}

function makeBuilding(def, index, m) {
  const random = seededRandom(1000 + index * 17);
  const [x0, x1] = def.x;
  const [y0, y1] = def.y;
  const width = x1 - x0;
  const depth = y1 - y0;
  const cx = (x0 + x1) / 2;
  const cy = (y0 + y1) / 2;
  const floorHeight = def.style === "glass" ? 3.8 : 3.2;
  const bay = def.style === "glass" ? 2.4 : 3.2;
  const baseHeight = def.store ? 4.8 : 0;
  const bodyHeight = def.h - baseHeight;
  const group = new THREE.Group();
  group.name = `building-${index}`;
  group.position.copy(toWorld(cx, cy, 0.15));
  const materials = [];

  const sideX = facadeMaterial(def.style, depth, bodyHeight, floorHeight, bay);
  const sideZ = facadeMaterial(def.style, width, bodyHeight, floorHeight, bay);
  const roof = m.roof.clone();
  materials.push(sideX, sideZ, roof);
  const body = new THREE.Mesh(new THREE.BoxGeometry(width, bodyHeight, depth), [sideX, sideX, roof, roof, sideZ, sideZ]);
  body.position.y = baseHeight + bodyHeight / 2;
  body.castShadow = true;
  body.receiveShadow = true;
  group.add(body);

  if (def.store) {
    const store = storefrontTexture(index);
    const storeMaterials = [width, depth].map((length) => {
      const map = store.map.clone();
      const emissiveMap = store.emissiveMap.clone();
      map.repeat.set(Math.max(1, Math.round(length / 14)), 1);
      emissiveMap.repeat.copy(map.repeat);
      map.needsUpdate = emissiveMap.needsUpdate = true;
      return new THREE.MeshStandardMaterial({ map, emissiveMap, emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.3, metalness: 0.3 });
    });
    materials.push(...storeMaterials);
    const base = new THREE.Mesh(new THREE.BoxGeometry(width - 0.6, baseHeight, depth - 0.6), [
      storeMaterials[1], storeMaterials[1], roof, roof, storeMaterials[0], storeMaterials[0],
    ]);
    base.position.y = baseHeight / 2;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);
    // 雨篷：朝向道路的两个立面
    const canopy = m.darkMetal;
    const nearX = Math.abs(x0) < Math.abs(x1) ? x0 : x1;
    const nearY = Math.abs(y0) < Math.abs(y1) ? y0 : y1;
    if (Math.abs(nearX) < 20) {
      const c = boxMesh([1.6, 0.12, depth - 1.2], canopy, new THREE.Vector3((nearX - cx) + Math.sign(nearX - cx) * 0.5, baseHeight - 0.6, 0));
      group.add(c);
    }
    if (Math.abs(nearY) < 20) {
      const c = boxMesh([width - 1.2, 0.12, 1.6], canopy, new THREE.Vector3(0, baseHeight - 0.6, -((nearY - cy) + Math.sign(nearY - cy) * 0.5)));
      group.add(c);
    }
  }

  // 女儿墙
  const parapet = m.concrete;
  const ph = 1.0;
  const top = def.h;
  group.add(boxMesh([width, ph, 0.3], parapet, new THREE.Vector3(0, top + ph / 2, depth / 2 - 0.15)));
  group.add(boxMesh([width, ph, 0.3], parapet, new THREE.Vector3(0, top + ph / 2, -depth / 2 + 0.15)));
  group.add(boxMesh([0.3, ph, depth], parapet, new THREE.Vector3(width / 2 - 0.15, top + ph / 2, 0)));
  group.add(boxMesh([0.3, ph, depth], parapet, new THREE.Vector3(-width / 2 + 0.15, top + ph / 2, 0)));
  // 屋顶设备
  const units = 2 + Math.floor(random() * 3);
  for (let k = 0; k < units; k += 1) {
    const w = 2 + random() * 3;
    const d = 2 + random() * 3;
    const h = 1.2 + random() * 1.8;
    group.add(
      boxMesh([w, h, d], m.galvanized, new THREE.Vector3((random() - 0.5) * (width - w - 2), top + h / 2, (random() - 0.5) * (depth - d - 2))),
    );
  }
  if (def.h > 30) {
    group.add(boxMesh([width * 0.4, 3.5, depth * 0.4], m.concrete, new THREE.Vector3(0, top + 1.75, 0)));
    group.add(cylinderMesh(0.08, 0.12, 8, m.galvanized, new THREE.Vector3(width * 0.1, top + 7.5, 0), 6));
  }

  group.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(group);
  return { group, materials, box, opacity: 1, target: 1 };
}

function buildBlocks(root, m) {
  const buildings = BUILDINGS.map((def, index) => makeBuilding(def, index, m));

  // 西北街区：建筑前绿化带
  const lawns = [
    { x: [-40, -12.8], y: [12.8, 15.2] },
    { x: [-14.8, -12.8], y: [15.2, 64] },
  ];
  // 西南：口袋公园
  const park = { x: [-42, -12.8], y: [-44, -12.8] };
  const grass = grassTexture();
  grass.repeat.set(0.25, 0.25);
  [...lawns, park].forEach(({ x, y }) => {
    // 用挤出体而非 Box：顶面 UV 即世界坐标（m），草地纹理密度与面积无关
    const shape = new THREE.Shape();
    shape.moveTo(x[0], y[0]);
    shape.lineTo(x[1], y[0]);
    shape.lineTo(x[1], y[1]);
    shape.lineTo(x[0], y[1]);
    shape.closePath();
    const lawn = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.07, bevelEnabled: false }), [m.grass, m.curb]);
    lawn.rotation.x = -Math.PI / 2;
    lawn.position.y = 0.15;
    lawn.receiveShadow = true;
    root.add(lawn);
  });
  // 公园园路
  const pathMaterial = m.concrete;
  root.add(boxMesh([2.4, 0.1, 42], pathMaterial, toWorld(-27.4, -28.4, 0.19), (Math.PI * 3) / 4));
  root.add(boxMesh([2.2, 0.1, 31.2], pathMaterial, toWorld(-27.6, -28.4, 0.19)));
  const parkTrees = [];
  const random = seededRandom(301);
  for (let i = 0; i < 16; i += 1) {
    const px = -40 + random() * 26;
    const py = -42 + random() * 27;
    if (Math.abs(px - py) < 3 || Math.abs(px + 27.6) < 2.5) continue;
    parkTrees.push([px, py]);
  }
  buildTrees(root, m, parkTrees, 307, false);
  // 长椅
  [[-22, -18], [-34, -38], [-30, -20]].forEach(([x, y]) => {
    root.add(boxMesh([1.8, 0.08, 0.5], m.bench, toWorld(x, y, 0.62)));
    root.add(boxMesh([1.8, 0.45, 0.06], m.bench, toWorld(x, y - 0.25, 0.88)));
    root.add(boxMesh([0.08, 0.45, 0.45], m.darkMetal, toWorld(x - 0.8, y, 0.4)));
    root.add(boxMesh([0.08, 0.45, 0.45], m.darkMetal, toWorld(x + 0.8, y, 0.4)));
  });

  return buildings;
}

function buildParkingLot(root, m) {
  const lot = { x: [15.5, 47], y: [-46, -15.5] };
  const w = lot.x[1] - lot.x[0];
  const d = lot.y[1] - lot.y[0];
  const texture = m.asphaltLot.map;
  texture.repeat.set(w / 8, d / 8);
  texture.needsUpdate = true;
  const pad = new THREE.Mesh(new THREE.BoxGeometry(w, 0.04, d), m.asphaltLot);
  pad.position.copy(toWorld((lot.x[0] + lot.x[1]) / 2, (lot.y[0] + lot.y[1]) / 2, 0.16));
  pad.receiveShadow = true;
  root.add(pad);

  const lines = [];
  const stallWidth = 2.6;
  const stallDepth = 5.2;
  const rows = [
    { y: -15.9, dir: -1 },
    { y: -32.2, dir: 1 },
    { y: -32.2, dir: -1 },
  ];
  const cars = new THREE.Group();
  const random = seededRandom(911);
  rows.forEach(({ y, dir }, rowIndex) => {
    for (let k = 0; k <= 11; k += 1) {
      const x = lot.x[0] + 1.5 + k * stallWidth;
      lines.push(groundRect(x, y + (dir * stallDepth) / 2, stallDepth, 0.12, Math.PI / 2, 0.19));
      if (k < 11 && random() < 0.62) {
        const car = createVehicle({ seed: 5000 + rowIndex * 50 + k, parked: true });
        const cx = x + stallWidth / 2;
        const cy = y + (dir * stallDepth) / 2;
        car.object.position.copy(toWorld(cx, cy, 0.18));
        car.object.rotation.y = dir < 0 ? Math.PI / 2 : -Math.PI / 2;
        car.object.rotation.y += (random() - 0.5) * 0.06;
        // 停放车辆无需转动车轮，整车参与合并
        car.object.traverse((object) => {
          object.userData.keep = false;
        });
        cars.add(car.object);
      }
    }
    lines.push(groundRect(lot.x[0] + 1.5 + (11 * stallWidth) / 2, y + dir * stallDepth, 11 * stallWidth, 0.12, 0, 0.19));
  });
  const lineMesh = new THREE.Mesh(mergeGeometries(lines), m.paintWhite);
  lineMesh.renderOrder = 1;
  root.add(lineMesh);
  // 停车场照明杆
  [[24, -25], [40, -25], [24, -40], [40, -40]].forEach(([x, y]) => {
    root.add(cylinderMesh(0.1, 0.14, 7, m.poleMetal, toWorld(x, y, 3.65), 10));
    root.add(boxMesh([1.2, 0.18, 0.5], m.lampHead, toWorld(x, y, 7.2)));
  });
  return cars;
}

function buildSkyline(root) {
  const random = seededRandom(4242);
  const spots = [];
  for (let i = 0; i < 140; i += 1) {
    const angle = random() * Math.PI * 2;
    const radius = 105 + random() * 190;
    const x = Math.cos(angle) * radius;
    const y = Math.sin(angle) * radius;
    if (Math.abs(x) < 16 || Math.abs(y) < 16) continue;
    if (Math.abs(x) < 78 && Math.abs(y) < 78) continue;
    spots.push([x, y, 14 + Math.pow(random(), 1.6) * 80, 14 + random() * 20, 14 + random() * 20]);
  }
  const textures = facadeTextures("concrete");
  const map = textures.map.clone();
  const emissiveMap = textures.emissiveMap.clone();
  map.repeat.set(1.5, 3);
  emissiveMap.repeat.copy(map.repeat);
  map.needsUpdate = emissiveMap.needsUpdate = true;
  const material = shared(
    new THREE.MeshStandardMaterial({ map, emissiveMap, emissive: 0xffffff, emissiveIntensity: 0, color: 0x9aa3ab, roughness: 0.8 }),
  );
  const geometry = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  const mesh = new THREE.InstancedMesh(geometry, material, spots.length);
  const matrix = new THREE.Matrix4();
  spots.forEach(([x, y, h, w, d], index) => {
    matrix.compose(toWorld(x, y, 0.15), new THREE.Quaternion(), new THREE.Vector3(w, h, d));
    mesh.setMatrixAt(index, matrix);
  });
  mesh.receiveShadow = true;
  root.add(mesh);
  return material;
}

// --------------------------------------------------------------------------------------------
// 入口
// --------------------------------------------------------------------------------------------

export function buildEnvironment() {
  const m = createMaterials();
  const root = new THREE.Group();
  root.name = "environment";
  const staticRoot = new THREE.Group();
  staticRoot.name = "environment-static";
  const nightTargets = {};

  buildGround(staticRoot, m);
  buildMarkings(staticRoot, m);
  const lamps = buildSignals(staticRoot, m);
  buildStreetFurniture(staticRoot, m, nightTargets);
  const parkedCars = buildParkingLot(staticRoot, m);
  const skyline = buildSkyline(staticRoot);
  const buildings = buildBlocks(staticRoot, m);
  root.add(mergeByMaterial(staticRoot));
  root.add(mergeByMaterial(parkedCars));

  const buildingRoot = new THREE.Group();
  buildingRoot.name = "buildings";
  buildings.forEach((building) => {
    const merged = mergeByMaterial(building.group);
    merged.position.copy(building.group.position);
    building.group = merged;
    buildingRoot.add(merged);
  });
  root.add(buildingRoot);

  // 夜间路口补光
  const cornerLights = [];
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      const light = new THREE.PointLight(0xffd29a, 0, 40, 2);
      light.position.copy(toWorld(sx * 9, sy * 9, 8.6));
      root.add(light);
      cornerLights.push(light);
    }
  }

  let signalSnapshot = signalState(0);
  return {
    root,
    buildingRoot,
    buildings,
    get signals() {
      return signalSnapshot;
    },
    update(time, night) {
      signalSnapshot = applySignals(lamps, time, night);
    },
    setNight(night) {
      nightTargets.lampHead.emissiveIntensity = 0.05 + night * 2.4;
      nightTargets.lampPool.opacity = night * 0.2;
      nightTargets.adPanel.emissiveIntensity = 0.1 + night * 1.2;
      cornerLights.forEach((light) => {
        light.intensity = night * 55;
      });
      skyline.emissiveIntensity = night * 0.9;
      buildings.forEach((building) => {
        building.materials.forEach((material) => {
          if (material.emissiveMap) material.emissiveIntensity = night * 1.25;
        });
      });
    },
  };
}
