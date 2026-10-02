import * as THREE from "three";
import { seededRandom } from "./common.js";

/*
 * 程序化纹理：全部由 Canvas 现场生成，不依赖任何外部贴图文件，
 * 因此本地 Flask 服务和 GitHub Pages 静态部署都能直接运行。
 */

let maxAnisotropy = 8;
const cache = new Map();

export function configureTextures(renderer) {
  maxAnisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
}

function createCanvas(width, height = width) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function toTexture(canvas, { color = true, repeat = true } = {}) {
  const texture = new THREE.CanvasTexture(canvas);
  if (color) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = maxAnisotropy;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  return texture;
}

function cached(key, factory) {
  if (!cache.has(key)) cache.set(key, factory());
  return cache.get(key);
}

/** 逐像素噪声，amplitude 为亮度扰动幅度。 */
function grain(ctx, width, height, amplitude, random, tint = [1, 1, 1]) {
  const image = ctx.getImageData(0, 0, width, height);
  const data = image.data;
  for (let i = 0; i < data.length; i += 4) {
    const n = (random() - 0.5) * amplitude;
    data[i] = Math.max(0, Math.min(255, data[i] + n * tint[0]));
    data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n * tint[1]));
    data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n * tint[2]));
  }
  ctx.putImageData(image, 0, 0);
}

function blotches(ctx, size, count, random, colors, minRadius, maxRadius, alpha) {
  for (let i = 0; i < count; i += 1) {
    const x = random() * size;
    const y = random() * size;
    const r = minRadius + random() * (maxRadius - minRadius);
    // 绘制 3×3 镜像副本，保证纹理可无缝平铺
    for (const ox of [-size, 0, size]) {
      for (const oy of [-size, 0, size]) {
        const gradient = ctx.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
        const color = colors[Math.floor(random() * colors.length)];
        gradient.addColorStop(0, `rgba(${color},${alpha})`);
        gradient.addColorStop(1, `rgba(${color},0)`);
        ctx.fillStyle = gradient;
        ctx.fillRect(x + ox - r, y + oy - r, r * 2, r * 2);
      }
    }
  }
}

/** 沥青：骨料颗粒 + 低频色差 + 细裂纹。一张纹理对应 8m × 8m。 */
export function asphaltTextures() {
  return cached("asphalt", () => {
    const size = 1024;
    const random = seededRandom(17);
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#3b3e41";
    ctx.fillRect(0, 0, size, size);
    blotches(ctx, size, 40, random, ["24,26,28", "70,72,74", "52,50,46"], 40, 160, 0.16);
    grain(ctx, size, size, 46, random);
    for (let i = 0; i < 9000; i += 1) {
      const shade = random() < 0.5 ? 25 + random() * 30 : 95 + random() * 70;
      ctx.fillStyle = `rgba(${shade},${shade},${shade - 4},${0.35 + random() * 0.45})`;
      const s = 0.8 + random() * 2.2;
      ctx.fillRect(random() * size, random() * size, s, s);
    }
    ctx.strokeStyle = "rgba(14,15,16,0.55)";
    for (let i = 0; i < 7; i += 1) {
      let x = random() * size;
      let y = random() * size;
      let angle = random() * Math.PI * 2;
      ctx.lineWidth = 0.8 + random() * 1.4;
      ctx.beginPath();
      ctx.moveTo(x, y);
      for (let step = 0; step < 40; step += 1) {
        angle += (random() - 0.5) * 0.9;
        x += Math.cos(angle) * 6;
        y += Math.sin(angle) * 6;
        ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    const map = toTexture(canvas);

    const roughCanvas = createCanvas(256);
    const roughCtx = roughCanvas.getContext("2d");
    roughCtx.fillStyle = "#d8d8d8";
    roughCtx.fillRect(0, 0, 256, 256);
    blotches(roughCtx, 256, 18, random, ["150,150,150", "255,255,255"], 12, 50, 0.4);
    grain(roughCtx, 256, 256, 40, random);
    const roughnessMap = toTexture(roughCanvas, { color: false });
    return { map, roughnessMap };
  });
}

/** 人行道铺装：错缝方砖，一张纹理对应 4m × 4m。 */
export function paverTexture() {
  return cached("paver", () => {
    const size = 1024;
    const random = seededRandom(29);
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#6f6d68";
    ctx.fillRect(0, 0, size, size);
    const rows = 8;
    const cols = 4;
    const th = size / rows;
    const tw = size / cols;
    for (let row = 0; row < rows; row += 1) {
      const offset = row % 2 ? tw / 2 : 0;
      for (let col = -1; col <= cols; col += 1) {
        const base = 150 + random() * 26;
        const warm = random() * 8;
        ctx.fillStyle = `rgb(${base + warm},${base + warm * 0.6},${base - 4})`;
        ctx.fillRect(col * tw + offset + 3, row * th + 3, tw - 6, th - 6);
        const gradient = ctx.createLinearGradient(0, row * th, 0, row * th + th);
        gradient.addColorStop(0, "rgba(255,255,255,0.06)");
        gradient.addColorStop(1, "rgba(0,0,0,0.08)");
        ctx.fillStyle = gradient;
        ctx.fillRect(col * tw + offset + 3, row * th + 3, tw - 6, th - 6);
      }
    }
    blotches(ctx, size, 26, random, ["70,66,60", "120,118,110"], 30, 120, 0.1);
    grain(ctx, size, size, 26, random);
    return toTexture(canvas);
  });
}

export function concreteTexture() {
  return cached("concrete", () => {
    const size = 512;
    const random = seededRandom(41);
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#b9b8b2";
    ctx.fillRect(0, 0, size, size);
    blotches(ctx, size, 30, random, ["150,148,140", "205,204,198"], 20, 90, 0.25);
    grain(ctx, size, size, 30, random);
    return toTexture(canvas);
  });
}

export function grassTexture() {
  return cached("grass", () => {
    const size = 512;
    const random = seededRandom(53);
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#4f6b34";
    ctx.fillRect(0, 0, size, size);
    blotches(ctx, size, 40, random, ["62,86,40", "92,110,52", "70,72,40"], 20, 80, 0.35);
    for (let i = 0; i < 14000; i += 1) {
      const g = 80 + random() * 70;
      ctx.strokeStyle = `rgba(${g * 0.55},${g},${g * 0.35},0.55)`;
      const x = random() * size;
      const y = random() * size;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (random() - 0.5) * 3, y - 2 - random() * 4);
      ctx.stroke();
    }
    return toTexture(canvas);
  });
}

/** 路面标线磨损：用于标线材质的 alphaMap。 */
export function paintWearTexture() {
  return cached("paint-wear", () => {
    const size = 256;
    const random = seededRandom(67);
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, size, size);
    blotches(ctx, size, 26, random, ["90,90,90", "160,160,160"], 6, 26, 0.5);
    grain(ctx, size, size, 70, random);
    return toTexture(canvas, { color: false });
  });
}

export function manholeTexture() {
  return cached("manhole", () => {
    const size = 256;
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    const c = size / 2;
    ctx.fillStyle = "#2a2b2c";
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = "#4a4a48";
    ctx.beginPath();
    ctx.arc(c, c, c - 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#2c2d2e";
    ctx.lineWidth = 5;
    for (let r = 20; r < c - 10; r += 16) {
      ctx.beginPath();
      ctx.arc(c, c, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(c, c);
      ctx.lineTo(c + Math.cos(a) * (c - 8), c + Math.sin(a) * (c - 8));
      ctx.stroke();
    }
    grain(ctx, size, size, 30, seededRandom(71));
    return toTexture(canvas, { repeat: false });
  });
}

/** 柔和的径向渐变：车辆接触阴影、路灯光斑、车灯光束共用。 */
export function radialTexture(inner = "rgba(255,255,255,1)", outer = "rgba(255,255,255,0)") {
  return cached(`radial-${inner}-${outer}`, () => {
    const size = 256;
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, inner);
    gradient.addColorStop(0.55, inner.replace(/[\d.]+\)$/, "0.45)"));
    gradient.addColorStop(1, outer);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
    return toTexture(canvas, { repeat: false });
  });
}

export function beamTexture() {
  return cached("beam", () => {
    const width = 128;
    const height = 256;
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    for (let y = 0; y < height; y += 1) {
      const t = y / height;
      const spread = 0.12 + t * 0.88;
      const alpha = Math.pow(1 - t, 1.6) * 0.9;
      const gradient = ctx.createLinearGradient(0, 0, width, 0);
      gradient.addColorStop(0, "rgba(255,244,214,0)");
      gradient.addColorStop(0.5 - spread / 2, "rgba(255,244,214,0)");
      gradient.addColorStop(0.5, `rgba(255,244,214,${alpha})`);
      gradient.addColorStop(0.5 + spread / 2, "rgba(255,244,214,0)");
      gradient.addColorStop(1, "rgba(255,244,214,0)");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, y, width, 1);
    }
    return toTexture(canvas, { repeat: false });
  });
}

/**
 * 建筑立面：8 列 × 8 层窗格的贴图组，含漫反射贴图与夜间亮窗自发光贴图。
 * style: glass（玻璃幕墙）| brick（砖墙住宅）| concrete（混凝土办公）
 */
export function facadeTextures(style) {
  return cached(`facade-${style}`, () => {
    const size = 1024;
    const cells = 8;
    const cell = size / cells;
    const random = seededRandom(style.length * 977 + 13);
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    const glow = createCanvas(size);
    const glowCtx = glow.getContext("2d");
    glowCtx.fillStyle = "#000";
    glowCtx.fillRect(0, 0, size, size);

    const palette = {
      glass: { wall: "#56636d", frame: "#2f3840", inset: 0.06, sill: 0.08 },
      brick: { wall: "#8a5442", frame: "#e3ddd2", inset: 0.24, sill: 0.3 },
      concrete: { wall: "#a9a59b", frame: "#52575b", inset: 0.16, sill: 0.2 },
    }[style];

    ctx.fillStyle = palette.wall;
    ctx.fillRect(0, 0, size, size);
    if (style === "brick") {
      for (let y = 0; y < size; y += 8) {
        for (let x = (y / 8) % 2 ? -8 : 0; x < size; x += 16) {
          const shade = 120 + random() * 40;
          ctx.fillStyle = `rgb(${shade + 20},${shade * 0.62},${shade * 0.48})`;
          ctx.fillRect(x + 1, y + 1, 14, 6);
        }
      }
    }
    if (style === "concrete") {
      ctx.fillStyle = "rgba(0,0,0,0.12)";
      for (let i = 0; i <= cells; i += 1) ctx.fillRect(0, i * cell - 2, size, 4);
    }

    for (let row = 0; row < cells; row += 1) {
      for (let col = 0; col < cells; col += 1) {
        const x0 = col * cell;
        const y0 = row * cell;
        const insetX = cell * palette.inset;
        const insetTop = cell * (palette.inset * 0.8);
        const insetBottom = cell * palette.sill;
        const wx = x0 + insetX;
        const wy = y0 + insetTop;
        const ww = cell - insetX * 2;
        const wh = cell - insetTop - insetBottom;
        ctx.fillStyle = palette.frame;
        ctx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
        const gradient = ctx.createLinearGradient(wx, wy, wx + ww * 0.4, wy + wh);
        const tone = 40 + random() * 30;
        gradient.addColorStop(0, `rgb(${tone + 70},${tone + 95},${tone + 120})`);
        gradient.addColorStop(0.55, `rgb(${tone + 10},${tone + 26},${tone + 40})`);
        gradient.addColorStop(1, `rgb(${tone},${tone + 12},${tone + 22})`);
        ctx.fillStyle = gradient;
        ctx.fillRect(wx, wy, ww, wh);
        ctx.fillStyle = palette.frame;
        ctx.fillRect(wx + ww / 2 - 2, wy, 4, wh);
        if (style !== "glass") ctx.fillRect(wx, wy + wh * 0.35, ww, 3);
        if (style === "glass") {
          ctx.fillStyle = "rgba(20,26,30,0.9)";
          ctx.fillRect(x0, y0 + cell - insetBottom * 0.6, cell, insetBottom * 0.6);
        }
        // 夜间亮窗：约 38% 的房间亮灯，色温随机
        if (random() < 0.38) {
          const warm = random();
          const r = 255;
          const g = Math.round(200 + warm * 40);
          const b = Math.round(120 + warm * 90);
          const level = 0.55 + random() * 0.45;
          glowCtx.fillStyle = `rgba(${r},${g},${b},${level})`;
          glowCtx.fillRect(wx, wy, ww, wh);
          glowCtx.fillStyle = "rgba(0,0,0,0.35)";
          glowCtx.fillRect(wx + ww / 2 - 2, wy, 4, wh);
          if (random() < 0.5) glowCtx.fillRect(wx, wy, ww * (0.2 + random() * 0.5), wh);
        }
      }
    }
    grain(ctx, size, size, 16, random);
    return { map: toTexture(canvas), emissiveMap: toTexture(glow) };
  });
}

/** 底商立面：大玻璃橱窗 + 招牌带。 */
export function storefrontTexture(seed) {
  return cached(`storefront-${seed}`, () => {
    const width = 1024;
    const height = 256;
    const random = seededRandom(seed * 131 + 7);
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    const glow = createCanvas(width, height);
    const glowCtx = glow.getContext("2d");
    glowCtx.fillStyle = "#000";
    glowCtx.fillRect(0, 0, width, height);
    const signColors = ["#c0392b", "#1f6f8b", "#2e7d4f", "#b8860b", "#5b3f8c", "#263238"];
    ctx.fillStyle = "#3a3d40";
    ctx.fillRect(0, 0, width, height);
    const units = 4;
    const unit = width / units;
    for (let i = 0; i < units; i += 1) {
      const x = i * unit;
      const sign = signColors[Math.floor(random() * signColors.length)];
      ctx.fillStyle = sign;
      ctx.fillRect(x + 6, 10, unit - 12, 44);
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      const letters = 3 + Math.floor(random() * 4);
      for (let k = 0; k < letters; k += 1) {
        ctx.fillRect(x + 24 + k * 30, 22, 20, 20);
      }
      glowCtx.fillStyle = "rgba(255,255,255,0.9)";
      for (let k = 0; k < letters; k += 1) glowCtx.fillRect(x + 24 + k * 30, 22, 20, 20);
      const gradient = ctx.createLinearGradient(0, 64, 0, height);
      gradient.addColorStop(0, "#8fa6b4");
      gradient.addColorStop(0.5, "#33434d");
      gradient.addColorStop(1, "#1d2428");
      ctx.fillStyle = gradient;
      ctx.fillRect(x + 10, 66, unit - 20, height - 76);
      ctx.fillStyle = "#1b1e20";
      ctx.fillRect(x + unit / 2 - 3, 66, 6, height - 76);
      ctx.fillRect(x + 10, 66, unit - 20, 5);
      glowCtx.fillStyle = `rgba(255,${210 + random() * 40},${150 + random() * 60},0.85)`;
      glowCtx.fillRect(x + 10, 66, unit - 20, height - 76);
    }
    return { map: toTexture(canvas), emissiveMap: toTexture(glow) };
  });
}

/** 车牌（蓝底白字，标准 440mm × 140mm 比例）。 */
export function plateTexture(text) {
  const canvas = createCanvas(256, 80);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#1747a6";
  ctx.fillRect(0, 0, 256, 80);
  ctx.strokeStyle = "#e8eef8";
  ctx.lineWidth = 4;
  ctx.strokeRect(5, 5, 246, 70);
  ctx.fillStyle = "#f4f7fb";
  ctx.font = "bold 46px 'Microsoft YaHei', 'PingFang SC', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 128, 43);
  const texture = toTexture(canvas, { repeat: false });
  return texture;
}

/** 站牌、标志牌等简单文字面板。 */
export function signTexture(lines, { background = "#1f5f3a", color = "#ffffff", width = 512, height = 128 } = {}) {
  return cached(`sign-${lines.join("|")}-${background}`, () => {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = color;
    ctx.lineWidth = 6;
    ctx.strokeRect(8, 8, width - 16, height - 16);
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const lineHeight = (height - 24) / lines.length;
    lines.forEach((line, index) => {
      ctx.font = `bold ${Math.round(lineHeight * 0.62)}px 'Microsoft YaHei', 'PingFang SC', sans-serif`;
      ctx.fillText(line, width / 2, 12 + lineHeight * (index + 0.5));
    });
    return toTexture(canvas, { repeat: false });
  });
}

/** 限速标志：白底红圈。 */
export function speedLimitTexture(limit) {
  return cached(`speed-${limit}`, () => {
    const size = 256;
    const canvas = createCanvas(size);
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(128, 128, 124, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#d32f2f";
    ctx.lineWidth = 26;
    ctx.beginPath();
    ctx.arc(128, 128, 108, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = "#111";
    ctx.font = "bold 104px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(limit), 128, 136);
    return toTexture(canvas, { repeat: false });
  });
}
