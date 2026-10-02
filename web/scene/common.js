import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";

/*
 * 坐标约定
 * --------
 * 数据坐标（模型输入/输出）：x 指向东，y 指向北，单位 m，右手系俯视。
 * 世界坐标（Three.js）：X 指向东，Y 向上，Z 指向南（即 Z = -y）。
 * 这样保持了右手系，车辆“左转”在画面上也是左转，不会出现镜像。
 * 地面上的平面 Shape 直接用数据坐标绘制，再绕 X 轴旋转 -90° 即落到世界坐标。
 */

export function toWorld(x, y, height = 0) {
  return new THREE.Vector3(x, height, -y);
}

export function worldFromPoint(point, height = 0) {
  return toWorld(Number(point[0]), Number(point[1]), height);
}

/** 数据坐标系下的航向角（rad，x 轴为 0，逆时针为正）对应的世界 rotation.y。 */
export function yawFromHeading(heading) {
  return heading;
}

/** 平面 Shape（数据坐标）→ 平铺于地面的 Mesh。 */
export function groundShapeMesh(shape, material, height = 0) {
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), material);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = height;
  mesh.receiveShadow = true;
  return mesh;
}

/** 在数据坐标下摆放一个沿 heading 方向、长 length 宽 width 的地面矩形几何体。 */
export function groundRect(cx, cy, length, width, heading = 0, height = 0) {
  const geometry = new THREE.PlaneGeometry(length, width);
  geometry.rotateX(-Math.PI / 2);
  geometry.rotateY(heading);
  geometry.translate(cx, height, -cy);
  return geometry;
}

export function hashString(text) {
  let hash = 2166136261;
  for (const char of String(text)) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function seededRandom(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pick(list, random) {
  return list[Math.floor(random() * list.length) % list.length];
}

export function canonicalType(type) {
  return ["pedestrian", "person", "ped", "walker"].includes(String(type).toLowerCase())
    ? "pedestrian"
    : "vehicle";
}

export function enableShadows(root, { cast = true, receive = true } = {}) {
  root.traverse((object) => {
    if (object.isMesh) {
      object.castShadow = cast;
      object.receiveShadow = receive;
    }
  });
  return root;
}

/** 静态物体冻结矩阵，减少每帧矩阵更新开销。 */
export function freeze(root) {
  root.updateMatrixWorld(true);
  root.traverse((object) => {
    object.matrixAutoUpdate = false;
  });
  return root;
}

export function disposeObject(root) {
  root.traverse((object) => {
    object.geometry?.dispose();
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    materials.forEach((material) => {
      if (!material || material.userData?.shared) return;
      if (material.map?.userData?.disposable) material.map.dispose();
      material.dispose();
    });
  });
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function wrapAngle(angle) {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** 标记为共享材质：disposeObject 清理动态物体时不会误释放。 */
export function shared(material) {
  material.userData.shared = true;
  return material;
}

/**
 * 将静态子树按（材质, 是否投射阴影）合并为少量网格，显著降低绘制调用数。
 * InstancedMesh、Line、带 userData.keep 标记的物体保持原样。
 */
export function mergeByMaterial(root) {
  root.updateMatrixWorld(true);
  const inverseRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const buckets = new Map();
  const keep = [];
  root.traverse((object) => {
    if (object === root) return;
    if (object.isInstancedMesh || object.isLine || object.isPoints || object.userData.keep) {
      if (!hasKeptAncestor(object, root)) keep.push(object);
      return;
    }
    if (!object.isMesh || hasKeptAncestor(object, root)) return;
    const transform = new THREE.Matrix4().multiplyMatrices(inverseRoot, object.matrixWorld);
    const flipped = transform.determinant() < 0;
    splitByMaterial(object.geometry, object.material).forEach(({ geometry, material }) => {
      const key = `${material.uuid}|${object.castShadow}|${object.receiveShadow}|${object.renderOrder}`;
      for (const name of Object.keys(geometry.attributes)) {
        if (!["position", "normal", "uv"].includes(name)) geometry.deleteAttribute(name);
      }
      if (!geometry.attributes.normal) geometry.computeVertexNormals();
      if (!geometry.attributes.uv) {
        geometry.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(geometry.attributes.position.count * 2), 2));
      }
      geometry.clearGroups();
      geometry.applyMatrix4(transform);
      if (flipped) flipWinding(geometry);
      if (!buckets.has(key)) buckets.set(key, { material, cast: object.castShadow, receive: object.receiveShadow, order: object.renderOrder, geometries: [] });
      buckets.get(key).geometries.push(geometry);
    });
  });

  const merged = new THREE.Group();
  merged.name = `${root.name || "static"}-merged`;
  for (const bucket of buckets.values()) {
    const geometry = mergeGeometries(bucket.geometries, false);
    bucket.geometries.forEach((item) => item.dispose());
    if (!geometry) continue;
    const mesh = new THREE.Mesh(geometry, bucket.material);
    mesh.castShadow = bucket.cast;
    mesh.receiveShadow = bucket.receive;
    mesh.renderOrder = bucket.order;
    merged.add(mesh);
  }
  keep.forEach((object) => {
    const matrix = new THREE.Matrix4().multiplyMatrices(inverseRoot, object.matrixWorld);
    object.removeFromParent();
    matrix.decompose(object.position, object.quaternion, object.scale);
    merged.add(object);
  });
  return merged;
}

function hasKeptAncestor(object, root) {
  let current = object.parent;
  while (current && current !== root) {
    if (current.userData.keep) return true;
    current = current.parent;
  }
  return false;
}

/** 多材质网格按 groups 拆分为（非索引几何体, 材质）列表。 */
function splitByMaterial(geometry, material) {
  if (!Array.isArray(material)) {
    return [{ geometry: geometry.index ? geometry.toNonIndexed() : geometry.clone(), material }];
  }
  const parts = [];
  geometry.groups.forEach((group) => {
    const groupMaterial = material[group.materialIndex];
    if (!groupMaterial) return;
    const part = new THREE.BufferGeometry();
    if (geometry.index) {
      Object.entries(geometry.attributes).forEach(([name, attribute]) => part.setAttribute(name, attribute));
      part.setIndex(Array.from(geometry.index.array.slice(group.start, group.start + group.count)));
      parts.push({ geometry: part.toNonIndexed(), material: groupMaterial });
    } else {
      Object.entries(geometry.attributes).forEach(([name, attribute]) => {
        const size = attribute.itemSize;
        part.setAttribute(name, new THREE.BufferAttribute(attribute.array.slice(group.start * size, (group.start + group.count) * size), size));
      });
      parts.push({ geometry: part, material: groupMaterial });
    }
  });
  return parts;
}

/** 负缩放（镜像）烘焙进顶点后需要翻转三角形绕序，否则正面朝内。 */
function flipWinding(geometry) {
  const count = geometry.attributes.position.count;
  for (let i = 0; i < count; i += 3) {
    for (const attribute of Object.values(geometry.attributes)) {
      const size = attribute.itemSize;
      for (let k = 0; k < size; k += 1) {
        const a = attribute.array[(i + 1) * size + k];
        attribute.array[(i + 1) * size + k] = attribute.array[(i + 2) * size + k];
        attribute.array[(i + 2) * size + k] = a;
      }
    }
  }
}
