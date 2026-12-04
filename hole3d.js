// 3D signature-hole previews for the round list.
//
// Each round card has a <div class="hole3d" data-round="ID">. For each one we
// pick the course's signature hole, build a little diorama of it (real
// elevation from AWS Terrain Tiles, real Esri satellite imagery on top, your
// shots from that round as glowing arcs, the pin) and spin it.
//
// All cards share ONE WebGL canvas fixed over the page; each frame we draw
// each visible card's scene into that card's rectangle (scissor), so dozens of
// cards don't each need their own WebGL context.
import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.min.js";

const IMAGERY = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?cors=1";
const TERRAIN = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
const CLUB_COLORS = [
  [/driver|^dr$|^1w$/i, 0xff5d73], [/wood|^\dw$/i, 0xffa24d], [/hybrid|rescue|^\dh$/i, 0xffe066],
  [/iron|^\di$/i, 0x4dc9ff], [/wedge|^(pw|gw|aw|sw|lw)$/i, 0xc58cff], [/putt/i, 0xffffff],
];
const NEON = 0x3cffd0;

// ---------- geo helpers ----------
const R = 6378137;
const worldPx = (lat, lon, z) => {
  const s = 256 * 2 ** z, sin = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * s, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * s];
};
const loadImage = (url) => new Promise((res, rej) => {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => res(img);
  img.onerror = () => rej(new Error("tile " + url));
  img.src = url;
});

// Stitch the tiles covering [lat/lon box] at zoom z onto one canvas.
async function mosaic(template, box, z) {
  const [x0, y0] = worldPx(box.north, box.west, z);
  const [x1, y1] = worldPx(box.south, box.east, z);
  const tx0 = Math.floor(x0 / 256), ty0 = Math.floor(y0 / 256);
  const tx1 = Math.floor(x1 / 256), ty1 = Math.floor(y1 / 256);
  const canvas = document.createElement("canvas");
  canvas.width = (tx1 - tx0 + 1) * 256;
  canvas.height = (ty1 - ty0 + 1) * 256;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const jobs = [];
  for (let tx = tx0; tx <= tx1; tx++)
    for (let ty = ty0; ty <= ty1; ty++) {
      const url = template.replace("{z}", z).replace("{x}", tx).replace("{y}", ty);
      jobs.push(loadImage(url).then((img) => ctx.drawImage(img, (tx - tx0) * 256, (ty - ty0) * 256)));
    }
  await Promise.all(jobs);
  return { canvas, ctx, z, ox: tx0 * 256, oy: ty0 * 256 };
}

// ---------- which hole ----------
let overrides = null;
async function signatureFor(course) {
  if (!overrides) {
    overrides = fetch("data/signature-holes.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  }
  const map = await overrides;
  const name = (course || "").toLowerCase();
  for (const [k, v] of Object.entries(map)) {
    if (!k.startsWith("_") && name.includes(k.toLowerCase())) return Number(v);
  }
  return null;
}
const hasGeo = (h) => h.pin && h.shots.some((s) => s.start);
const teeOf = (h) => h.shots.find((s) => s.start)?.start;
const dist = (a, b) => {
  const dy = (b.lat - a.lat) * 110540, dx = (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
};
async function pickHole(round) {
  const holes = (round.holes || []).filter(hasGeo);
  if (!holes.length) return null;
  const sig = await signatureFor(round.course);
  const chosen = sig && holes.find((h) => h.number === sig);
  if (chosen) return { hole: chosen, why: "Signature" };
  const longest = holes.reduce((a, h) => (dist(teeOf(h), h.pin) > dist(teeOf(a), a.pin) ? h : a));
  return { hole: longest, why: "Longest" };
}

// ---------- build one diorama ----------
async function buildHole(hole) {
  const tee = teeOf(hole), pin = hole.pin;
  const lat0 = (tee.lat + pin.lat) / 2, lon0 = (tee.lon + pin.lon) / 2;
  const mLat = 110540, mLon = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const toEN = (p) => [(p.lon - lon0) * mLon, (p.lat - lat0) * mLat];
  const [te, tn] = toEN(tee), [pe, pn] = toEN(pin);
  const th = Math.atan2(pn - tn, pe - te); // tee -> pin becomes +u
  const toUV = (p) => { const [e, n] = toEN(p); return [e * Math.cos(th) + n * Math.sin(th), -e * Math.sin(th) + n * Math.cos(th)]; };
  const toLL = (u, v) => {
    const e = u * Math.cos(th) - v * Math.sin(th), n = u * Math.sin(th) + v * Math.cos(th);
    return { lat: lat0 + n / mLat, lon: lon0 + e / mLon };
  };

  // Box around tee, pin and every shot, padded, at least a bit wide.
  const pts = [tee, pin];
  hole.shots.forEach((s) => { s.start && pts.push(s.start); s.end && pts.push(s.end); });
  const uv = pts.map(toUV);
  const len = Math.max(60, Math.max(...uv.map((p) => p[0])) - Math.min(...uv.map((p) => p[0])));
  const pad = len * 0.12 + 18;
  const u0 = Math.min(...uv.map((p) => p[0])) - pad, u1 = Math.max(...uv.map((p) => p[0])) + pad;
  const half = Math.max(len * 0.26, Math.max(...uv.map((p) => Math.abs(p[1]))) + pad);
  const L = u1 - u0, W = half * 2;

  const corners = [toLL(u0, -half), toLL(u0, half), toLL(u1, -half), toLL(u1, half)];
  const box = {
    north: Math.max(...corners.map((c) => c.lat)), south: Math.min(...corners.map((c) => c.lat)),
    east: Math.max(...corners.map((c) => c.lon)), west: Math.min(...corners.map((c) => c.lon)),
  };
  const diag = Math.hypot(L, W);
  const zImg = Math.max(14, Math.min(18, Math.floor(Math.log2((900 * 40075016 * Math.cos((lat0 * Math.PI) / 180)) / (256 * diag)))));
  const [img, dem] = await Promise.all([mosaic(IMAGERY, box, zImg), mosaic(TERRAIN, box, 15)]);

  // Elevation sampler (bilinear) from the terrarium mosaic.
  const D = dem.ctx.getImageData(0, 0, dem.canvas.width, dem.canvas.height).data;
  const dw = dem.canvas.width, dh = dem.canvas.height;
  const raw = (x, y) => {
    x = Math.max(0, Math.min(dw - 1, x)); y = Math.max(0, Math.min(dh - 1, y));
    const i = (y * dw + x) * 4;
    return D[i] * 256 + D[i + 1] + D[i + 2] / 256 - 32768;
  };
  const elev = (p) => {
    const [wx, wy] = worldPx(p.lat, p.lon, 15);
    const x = wx - dem.ox - 0.5, y = wy - dem.oy - 0.5, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    return raw(xi, yi) * (1 - fx) * (1 - fy) + raw(xi + 1, yi) * fx * (1 - fy) + raw(xi, yi + 1) * (1 - fx) * fy + raw(xi + 1, yi + 1) * fx * fy;
  };

  // Top surface grid.
  const nu = 110, nv = Math.max(28, Math.round((nu * W) / L));
  const heights = new Float32Array((nu + 1) * (nv + 1));
  const uvs = new Float32Array((nu + 1) * (nv + 1) * 2);
  let hMin = Infinity, hMax = -Infinity;
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const k = j * (nu + 1) + i;
      const p = toLL(u0 + (L * i) / nu, -half + (W * j) / nv);
      const h = elev(p);
      heights[k] = h; hMin = Math.min(hMin, h); hMax = Math.max(hMax, h);
      const [px, py] = worldPx(p.lat, p.lon, zImg);
      uvs[k * 2] = (px - img.ox) / img.canvas.width;
      uvs[k * 2 + 1] = 1 - (py - img.oy) / img.canvas.height;
    }
  // Flat delta courses get more exaggeration than mountain ones.
  const relief = Math.max(1, hMax - hMin);
  const exag = Math.min(5, Math.max(1.4, 22 / relief));
  const S = 2 / L; // scene units per metre: the hole is 2 units long
  const X = (u) => (u - u0) * S - 1, Z = (v) => -v * S;
  const Y = (h) => (h - hMin) * exag * S;

  const pos = new Float32Array((nu + 1) * (nv + 1) * 3);
  for (let j = 0; j <= nv; j++)
    for (let i = 0; i <= nu; i++) {
      const k = j * (nu + 1) + i;
      pos[k * 3] = X(u0 + (L * i) / nu); pos[k * 3 + 1] = Y(heights[k]); pos[k * 3 + 2] = Z(-half + (W * j) / nv);
    }
  const idx = [];
  for (let j = 0; j < nv; j++)
    for (let i = 0; i < nu; i++) {
      const a = j * (nu + 1) + i, b = a + 1, c = a + nu + 1, d = c + 1;
      idx.push(a, b, c, b, d, c); // counter-clockwise seen from above
    }
  const topGeo = new THREE.BufferGeometry();
  topGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  topGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  topGeo.setIndex(idx);
  topGeo.computeVertexNormals();
  const tex = new THREE.CanvasTexture(img.canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;

  const group = new THREE.Group();
  group.add(new THREE.Mesh(topGeo, new THREE.MeshLambertMaterial({ map: tex })));

  // Slab walls + neon rim.
  const base = -0.14;
  const ring = [];
  for (let i = 0; i <= nu; i++) ring.push(i);
  for (let j = 1; j <= nv; j++) ring.push(j * (nu + 1) + nu);
  for (let i = nu - 1; i >= 0; i--) ring.push(nv * (nu + 1) + i);
  for (let j = nv - 1; j >= 0; j--) ring.push(j * (nu + 1));
  const wall = [], rim = [];
  for (let r = 0; r < ring.length - 1; r++) {
    const a = ring[r], b = ring[r + 1];
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2];
    const bx = pos[b * 3], by = pos[b * 3 + 1], bz = pos[b * 3 + 2];
    wall.push(ax, ay, az, bx, by, bz, ax, base, az, bx, by, bz, bx, base, bz, ax, base, az);
    rim.push(ax, ay + 0.002, az);
  }
  const wallGeo = new THREE.BufferGeometry();
  wallGeo.setAttribute("position", new THREE.Float32BufferAttribute(wall, 3));
  group.add(new THREE.Mesh(wallGeo, new THREE.MeshBasicMaterial({ color: 0x07140f, side: THREE.DoubleSide })));
  const rimGeo = new THREE.BufferGeometry();
  rimGeo.setAttribute("position", new THREE.Float32BufferAttribute(rim, 3));
  group.add(new THREE.LineLoop(rimGeo, new THREE.LineBasicMaterial({ color: NEON, transparent: true, opacity: 0.9 })));
  const bx0 = -1, bx1 = 1, bz0 = Z(half), bz1 = Z(-half);
  const baseLine = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(bx0, base, bz0), new THREE.Vector3(bx1, base, bz0),
    new THREE.Vector3(bx1, base, bz1), new THREE.Vector3(bx0, base, bz1)]);
  group.add(new THREE.LineLoop(baseLine, new THREE.LineBasicMaterial({ color: NEON, transparent: true, opacity: 0.35 })));

  // Shots as glowing arcs.
  const ground = (p) => { const [u, v] = toUV(p); return new THREE.Vector3(X(u), Y(elev(p)) + 0.006, Z(v)); };
  hole.shots.forEach((s) => {
    if (!s.start || !s.end) return;
    const a = ground(s.start), b = ground(s.end);
    const putt = s.type === "PUTT" || /putt/i.test(s.club || "");
    const peak = putt ? 0.004 : Math.min(0.45, Math.max(0.05, a.distanceTo(b) * 0.28));
    const curvePts = [];
    for (let t = 0; t <= 1.0001; t += 1 / 32) {
      const p = a.clone().lerp(b, t);
      p.y += Math.sin(Math.PI * t) * peak;
      curvePts.push(p);
    }
    const color = (CLUB_COLORS.find(([re]) => re.test(s.club || "")) || [0, putt ? 0xffffff : 0xb8c4c0])[1];
    const curve = new THREE.CatmullRomCurve3(curvePts);
    group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.007, 6, false),
      new THREE.MeshBasicMaterial({ color })));
    group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.02, 6, false),
      new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.18, depthWrite: false, blending: THREE.AdditiveBlending })));
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.014, 12, 8), new THREE.MeshBasicMaterial({ color }));
    dot.position.copy(b);
    group.add(dot);
  });

  // Pin + flag.
  const pinPos = ground(pin);
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.2, 6), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  pole.position.set(pinPos.x, pinPos.y + 0.1, pinPos.z);
  const flagShape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(0.075, -0.022), new THREE.Vector2(0, -0.045)]);
  const flag = new THREE.Mesh(new THREE.ShapeGeometry(flagShape), new THREE.MeshBasicMaterial({ color: 0xff3d6e, side: THREE.DoubleSide }));
  flag.position.set(pinPos.x, pinPos.y + 0.2, pinPos.z);
  const glow = new THREE.Mesh(new THREE.RingGeometry(0.02, 0.045, 24),
    new THREE.MeshBasicMaterial({ color: NEON, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false }));
  glow.rotation.x = -Math.PI / 2;
  glow.position.set(pinPos.x, pinPos.y + 0.004, pinPos.z);
  group.add(pole, flag, glow);

  // Centre the model on its own footprint and middle height.
  const mid = (Y(hMax) + base) / 2;
  group.position.y = -mid;
  return { group, glow };
}

// ---------- renderer & loop ----------
let renderer, canvas;
const items = new Map(); // element -> { scene, camera, model, hover, state }
function ensureRenderer() {
  if (renderer) return;
  canvas = document.createElement("canvas");
  canvas.className = "hole3d-canvas";
  document.body.appendChild(canvas);
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
  renderer.setClearColor(0x000000, 0);
  renderer.setScissorTest(true);
  resize();
  window.addEventListener("resize", resize);
  requestAnimationFrame(loop);
}
function resize() {
  renderer.setSize(window.innerWidth, window.innerHeight, false);
}

function makeScene() {
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xdffcff, 0x0a1a14, 1.6));
  const sun = new THREE.DirectionalLight(0xffffff, 1.4);
  sun.position.set(1.5, 3, 1);
  scene.add(sun);
  const grid = new THREE.GridHelper(6, 30, NEON, NEON);
  grid.material.transparent = true;
  grid.material.opacity = 0.12;
  grid.position.y = -0.42;
  scene.add(grid);
  const camera = new THREE.PerspectiveCamera(32, 1.6, 0.05, 50);
  camera.position.set(0, 1.25, 2.55);
  camera.lookAt(0, -0.05, 0);
  return { scene, camera, grid };
}

let last = performance.now();
function loop(now) {
  requestAnimationFrame(loop);
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const listVisible = !document.getElementById("list-view")?.hidden;
  renderer.setScissor(0, 0, window.innerWidth, window.innerHeight);
  renderer.clear();
  if (!listVisible) return;
  const H = window.innerHeight;
  for (const [el, it] of items) {
    if (!it.model || !el.isConnected) continue;
    const r = el.getBoundingClientRect();
    if (r.bottom < 0 || r.top > H || r.width < 2) continue;
    it.spin += dt * (it.hover ? 0.9 : 0.28);
    it.model.group.rotation.y = it.spin;
    it.model.glow.material.opacity = 0.45 + 0.35 * Math.sin(now / 400);
    it.grid.position.z = ((now / 4000) % 0.2);
    it.camera.aspect = r.width / r.height;
    it.camera.updateProjectionMatrix();
    renderer.setViewport(r.left, H - r.bottom, r.width, r.height);
    renderer.setScissor(r.left, H - r.bottom, r.width, r.height);
    renderer.render(it.scene, it.camera);
  }
}

// ---------- wiring cards ----------
const queue = [];
const built = new Map(); // round id -> { model, label }  (reused when the list re-renders)
let busy = false;
async function pump() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const el = queue.shift();
    const it = items.get(el);
    const id = el.dataset.round;
    const label = el.querySelector(".h3d-label");
    if (built.has(id)) {
      const b = built.get(id);
      it.model = b.model;
      it.scene.add(b.model.group); // moves it out of the old card's scene
      if (label) label.textContent = b.label;
      el.classList.add("h3d-ready");
      continue;
    }
    try {
      const round = await fetch(`data/rounds/${encodeURIComponent(el.dataset.round)}.json`).then((r) => r.json());
      const pick = await pickHole(round);
      if (!pick) { el.classList.add("h3d-empty"); if (label) label.textContent = "No GPS shots"; continue; }
      const h = pick.hole;
      if (label) label.textContent = `${pick.why} · Hole ${h.number}${h.par ? ` · Par ${h.par}` : ""}${h.strokes ? ` · You ${h.strokes}` : ""}`;
      el.dataset.hole = h.number;
      it.model = await buildHole(h);
      it.scene.add(it.model.group);
      built.set(id, { model: it.model, label: label ? label.textContent : "" });
      el.classList.add("h3d-ready");
    } catch (e) {
      console.warn("3D preview failed", el.dataset.round, e);
      el.classList.add("h3d-error");
    }
  }
  busy = false;
}

const io = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  entries.forEach((e) => {
    if (!e.isIntersecting) return;
    io.unobserve(e.target);
    queue.push(e.target);
    pump();
  });
}, { rootMargin: "300px" }) : null;

function scan() {
  const els = document.querySelectorAll(".hole3d[data-round]");
  if (!els.length) return;
  try { ensureRenderer(); } catch (e) {
    console.warn("WebGL unavailable", e);
    els.forEach((el) => el.classList.add("h3d-error"));
    return;
  }
  for (const [el] of items) if (!el.isConnected) items.delete(el);
  els.forEach((el) => {
    if (items.has(el)) return;
    const { scene, camera, grid } = makeScene();
    const it = { scene, camera, grid, model: null, hover: false, spin: Math.random() * Math.PI * 2 };
    items.set(el, it);
    const card = el.closest(".round-card") || el;
    card.addEventListener("mouseenter", () => (it.hover = true));
    card.addEventListener("mouseleave", () => (it.hover = false));
    if (io) io.observe(el); else { queue.push(el); pump(); }
  });
}

window.Hole3D = { scan };
scan();
