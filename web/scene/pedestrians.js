import * as THREE from "three";
import { clamp, pick, seededRandom, shared } from "./common.js";
import { radialTexture } from "./textures.js";

/*
 * 程序化行人
 * ----------
 * 关节化人体：骨盆 → 躯干/头部，肩 → 上臂 → 肘 → 前臂，髋 → 大腿 → 膝 → 小腿 → 足。
 * 步态由行进距离驱动（相位 = 距离 / 步幅），因此脚步频率与轨迹速度一致；
 * 速度趋近 0 时平滑过渡到站立姿态。局部坐标 +X 为面朝方向。
 */

const SKIN = [0xf1c7a5, 0xe0ac87, 0xc68862, 0x8d5a3b, 0xf5d6bf];
const HAIR = [0x1b1714, 0x2e221a, 0x4a3324, 0x8b6a43, 0x6b6b6b];
const TOPS = [0x2f6db0, 0xc0392b, 0x2e7d4f, 0xe3e1db, 0x3b3f45, 0xd9a43a, 0x7b4fa0, 0x1f8a8a, 0xb5651d];
const BOTTOMS = [0x2b3445, 0x1d1f22, 0x4a5563, 0x6b5a45, 0x2f4a6b];
const SHOES = [0xeeeeee, 0x1a1a1a, 0x6b4a2f, 0x3c4d64];

const materialCache = new Map();
function cloth(color, roughness = 0.82) {
  const key = `${color}-${roughness}`;
  if (!materialCache.has(key)) {
    materialCache.set(key, shared(new THREE.MeshStandardMaterial({ color, roughness, metalness: 0 })));
  }
  return materialCache.get(key);
}

const contactMaterial = shared(
  new THREE.MeshBasicMaterial({
    map: radialTexture("rgba(0,0,0,0.7)", "rgba(0,0,0,0)"),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  }),
);

function limb(radiusTop, radiusBottom, length, material) {
  // 圆台 + 端部球体，比胶囊体更接近四肢的锥度
  const group = new THREE.Group();
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, length, 12), material);
  shaft.position.y = -length / 2;
  const top = new THREE.Mesh(new THREE.SphereGeometry(radiusTop, 12, 8), material);
  const bottom = new THREE.Mesh(new THREE.SphereGeometry(radiusBottom, 12, 8), material);
  bottom.position.y = -length;
  group.add(shaft, top, bottom);
  return group;
}

export function createPedestrian({ seed = 1 } = {}) {
  const random = seededRandom(seed);
  const scale = 0.92 + random() * 0.16;
  const skin = cloth(pick(SKIN, random), 0.6);
  const hair = cloth(pick(HAIR, random), 0.7);
  const top = cloth(pick(TOPS, random));
  const bottom = cloth(pick(BOTTOMS, random));
  const shoe = cloth(pick(SHOES, random), 0.5);
  const longCoat = random() < 0.3;
  const hasBackpack = random() < 0.4;

  const root = new THREE.Group();
  root.name = "pedestrian";
  const body = new THREE.Group();
  body.scale.setScalar(scale);
  root.add(body);

  const hipHeight = 0.93;
  const pelvis = new THREE.Group();
  pelvis.position.y = hipHeight;
  body.add(pelvis);

  const hips = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 10), bottom);
  hips.scale.set(0.75, 0.6, 1.15);
  pelvis.add(hips);

  const spine = new THREE.Group();
  spine.position.y = 0.04;
  pelvis.add(spine);

  const torsoProfile = [
    [0.0, 0.0], [0.15, 0.0], [0.155, 0.12], [0.16, 0.26], [0.185, 0.4], [0.18, 0.47], [0.11, 0.53], [0.0, 0.54],
  ].map(([r, y]) => new THREE.Vector2(r, y));
  const torso = new THREE.Mesh(new THREE.LatheGeometry(torsoProfile, 20), top);
  torso.scale.set(0.68, 1, 1.12);
  spine.add(torso);
  if (longCoat) {
    const coat = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.21, 0.42, 16, 1, true), top);
    coat.scale.set(0.72, 1, 1.12);
    coat.position.y = -0.14;
    coat.material = cloth(top.color.getHex(), 0.85);
    spine.add(coat);
  }

  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.09, 10), skin);
  neck.position.y = 0.58;
  spine.add(neck);
  const head = new THREE.Group();
  head.position.y = 0.7;
  spine.add(head);
  const skull = new THREE.Mesh(new THREE.SphereGeometry(0.105, 20, 14), skin);
  skull.scale.set(1.0, 1.16, 0.92);
  head.add(skull);
  const hairCap = new THREE.Mesh(new THREE.SphereGeometry(0.112, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hair);
  hairCap.scale.set(1.04, 1.12, 0.98);
  hairCap.position.set(-0.012, 0.018, 0);
  hairCap.rotation.z = 0.25;
  head.add(hairCap);
  const nose = new THREE.Mesh(new THREE.SphereGeometry(0.018, 8, 6), skin);
  nose.position.set(0.1, -0.01, 0);
  head.add(nose);

  if (hasBackpack) {
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.34, 0.28), cloth(pick([0x222222, 0x8a2a2a, 0x2f4f6f, 0x556b2f], random)));
    pack.position.set(-0.17, 0.3, 0);
    spine.add(pack);
  }

  const arms = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(0, 0.47, side * 0.2);
    spine.add(shoulder);
    const upper = limb(0.048, 0.042, 0.27, top);
    shoulder.add(upper);
    const elbow = new THREE.Group();
    elbow.position.y = -0.28;
    shoulder.add(elbow);
    elbow.add(limb(0.04, 0.034, 0.25, longCoat ? top : skin));
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.042, 10, 8), skin);
    hand.scale.set(0.8, 1.2, 0.6);
    hand.position.y = -0.29;
    elbow.add(hand);
    shoulder.rotation.x = side * 0.06;
    arms.push({ shoulder, elbow, side });
  }

  const legs = [];
  for (const side of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(0, -0.02, side * 0.095);
    pelvis.add(hip);
    hip.add(limb(0.075, 0.056, 0.42, bottom));
    const knee = new THREE.Group();
    knee.position.y = -0.43;
    hip.add(knee);
    knee.add(limb(0.055, 0.042, 0.4, bottom));
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.25, 0.075, 0.1), shoe);
    foot.geometry.translate(0.05, 0, 0);
    foot.position.y = -0.44;
    knee.add(foot);
    legs.push({ hip, knee, foot, side });
  }

  root.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });

  const contact = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.9), contactMaterial);
  contact.rotation.x = -Math.PI / 2;
  contact.position.y = 0.02;
  root.add(contact);

  const strideLength = 1.45 * scale;
  let phase = random() * Math.PI * 2;
  let gait = 0;

  return {
    object: root,
    height: 1.75 * scale,
    length: 0.5,
    width: 0.6,
    /** distance: 本帧位移 (m)；speed: m/s；dt: 帧间隔 (s)；time: 秒 */
    update({ distance = 0, speed = 0, dt = 0.016, time = 0 }) {
      const targetGait = clamp(speed / 1.3, 0, 1.25);
      gait += (targetGait - gait) * clamp(dt * 6, 0, 1);
      phase += (Math.abs(distance) / strideLength) * Math.PI * 2;
      const amplitude = Math.min(1, gait);
      const swing = Math.sin(phase);

      legs.forEach(({ hip, knee, foot, side }) => {
        const s = side < 0 ? swing : -swing;
        const lift = Math.max(0, Math.sin(phase + (side < 0 ? 0 : Math.PI) + Math.PI / 2));
        hip.rotation.z = s * 0.46 * amplitude;
        knee.rotation.z = -(0.08 + lift * 0.9) * amplitude;
        foot.rotation.z = (-hip.rotation.z - knee.rotation.z) * 0.6;
      });
      arms.forEach(({ shoulder, elbow, side }) => {
        const s = side < 0 ? -swing : swing;
        shoulder.rotation.z = s * 0.42 * amplitude;
        elbow.rotation.z = (0.18 + Math.max(0, s) * 0.45) * amplitude + 0.06;
      });
      const breathe = Math.sin(time * 1.6) * 0.004;
      pelvis.position.y = hipHeight - 0.012 * amplitude + Math.abs(Math.cos(phase)) * 0.035 * amplitude + breathe;
      pelvis.rotation.y = swing * 0.08 * amplitude;
      spine.rotation.y = -swing * 0.14 * amplitude;
      spine.rotation.z = -0.05 * amplitude;
      head.rotation.y = swing * 0.04 * amplitude;
    },
  };
}
