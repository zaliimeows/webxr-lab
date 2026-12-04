// WebXR Lab for Meta Quest 3: immersive VR + mixed reality (passthrough), controllers + hands,
// grab / throw with simple physics, haptics, hit-test placement, plane + mesh detection, in-world panels.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { XRControllerModelFactory } from "three/addons/webxr/XRControllerModelFactory.js";
import { XRHandModelFactory } from "three/addons/webxr/XRHandModelFactory.js";

// ---------------- renderer / scene ----------------
const canvas = document.getElementById("view");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType("local-floor");

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, innerWidth / innerHeight, 0.01, 60);
camera.position.set(0, 1.6, 1.6);

const orbit = new OrbitControls(camera, canvas);
orbit.target.set(0, 1.0, -0.6);
orbit.enableDamping = true;
orbit.update();

// VR-only room (hidden in mixed reality so you see your real room)
const vrRoom = new THREE.Group();
scene.add(vrRoom);
{
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(30, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false,
      uniforms: { top: { value: new THREE.Color("#1d2a4a") }, bot: { value: new THREE.Color("#07090e") } },
      vertexShader: "varying vec3 p; void main(){ p = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
      fragmentShader: "uniform vec3 top; uniform vec3 bot; varying vec3 p; void main(){ gl_FragColor = vec4(mix(bot, top, smoothstep(-0.2, 0.6, p.y)), 1.0); }",
    })
  );
  vrRoom.add(sky);
  const floor = new THREE.Mesh(new THREE.CircleGeometry(8, 64), new THREE.MeshStandardMaterial({ color: "#151a24", roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  vrRoom.add(floor);
  const grid = new THREE.GridHelper(16, 32, 0x2d3a55, 0x1c2433);
  grid.position.y = 0.002;
  vrRoom.add(grid);
}
// lab table
const TABLE = { x: 0, z: -0.75, w: 1.4, d: 0.7, h: 0.78 };
const table = new THREE.Mesh(
  new THREE.BoxGeometry(TABLE.w, 0.04, TABLE.d),
  new THREE.MeshStandardMaterial({ color: "#d8dde6", roughness: 0.6 })
);
table.position.set(TABLE.x, TABLE.h - 0.02, TABLE.z);
table.castShadow = table.receiveShadow = true;
vrRoom.add(table);
for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, TABLE.h - 0.04), new THREE.MeshStandardMaterial({ color: "#8a93a3" }));
  leg.position.set(TABLE.x + sx * (TABLE.w / 2 - 0.06), (TABLE.h - 0.04) / 2, TABLE.z + sz * (TABLE.d / 2 - 0.06));
  vrRoom.add(leg);
}

scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x20242c, 1.4));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(1.5, 4, 1.2);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.5, far: 10 });
scene.add(sun);

// ---------------- grabbable objects + simple physics ----------------
const COLORS = ["#6ea8ff", "#5fd39a", "#ff7a7a", "#f2c14e", "#c48bff", "#5ad1e0"];
const SHAPES = [
  () => new THREE.BoxGeometry(0.09, 0.09, 0.09),
  () => new THREE.SphereGeometry(0.05, 32, 16),
  () => new THREE.CylinderGeometry(0.045, 0.045, 0.1, 32),
  () => new THREE.TorusKnotGeometry(0.035, 0.013, 96, 12),
  () => new THREE.IcosahedronGeometry(0.055),
  () => new THREE.ConeGeometry(0.05, 0.1, 32),
];
const things = [];
let gravity = true;
let spawnCount = 0;

function makeThing(pos) {
  const geo = SHAPES[spawnCount % SHAPES.length]();
  geo.computeBoundingSphere();
  const mat = new THREE.MeshStandardMaterial({ color: COLORS[spawnCount % COLORS.length], roughness: 0.35, metalness: 0.1 });
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = m.receiveShadow = true;
  m.position.copy(pos);
  m.userData = { v: new THREE.Vector3(), w: new THREE.Vector3(), r: geo.boundingSphere.radius, held: null, base: mat.color.clone() };
  scene.add(m);
  things.push(m);
  spawnCount++;
  return m;
}
function resetThings() {
  for (const t of things.splice(0)) { t.parent?.remove(t); t.geometry.dispose(); t.material.dispose(); }
  spawnCount = 0;
  for (let i = 0; i < 6; i++) makeThing(new THREE.Vector3(TABLE.x - 0.5 + i * 0.2, TABLE.h + 0.08, TABLE.z + (i % 2 ? 0.1 : -0.1)));
}

let floorY = 0;            // in mixed reality: the real floor (lowest horizontal plane), else 0
const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3(), q = new THREE.Quaternion();

function stepPhysics(dt) {
  const inVR = !isAR;
  for (const t of things) {
    const u = t.userData;
    if (u.held) continue;
    if (gravity) u.v.y -= 9.8 * dt;
    t.position.addScaledVector(u.v, dt);
    if (u.w.lengthSq() > 1e-6) {
      q.setFromAxisAngle(tmp.copy(u.w).normalize(), u.w.length() * dt);
      t.quaternion.premultiply(q);
      u.w.multiplyScalar(Math.pow(0.4, dt));
    }
    // table top (VR room)
    if (inVR && Math.abs(t.position.x - TABLE.x) < TABLE.w / 2 && Math.abs(t.position.z - TABLE.z) < TABLE.d / 2) {
      const top = TABLE.h + u.r * 0.8;
      if (t.position.y < top && t.position.y > TABLE.h - 0.05 && u.v.y < 0) bounce(t, top);
    }
    // floor
    const fy = floorY + u.r * 0.8;
    if (t.position.y < fy) bounce(t, fy);
    if (!gravity) u.v.multiplyScalar(Math.pow(0.5, dt));
  }
}
function bounce(t, y) {
  const u = t.userData;
  t.position.y = y;
  if (Math.abs(u.v.y) > 0.6) pulseNearest(t.position, 0.15, 20);
  u.v.y = -u.v.y * 0.35;
  u.v.x *= 0.82; u.v.z *= 0.82;
  if (Math.abs(u.v.y) < 0.15) u.v.y = 0;
}

// ---------------- in-world panels (canvas textures) ----------------
function canvasPanel(wPx, hPx, wM) {
  const c = document.createElement("canvas");
  c.width = wPx; c.height = hPx;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(wM, wM * hPx / wPx),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true })
  );
  return { c, ctx: c.getContext("2d"), tex, mesh, w: wPx, h: hPx };
}
function rr(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }

// control panel with buttons
const BTN = [
  { id: "spawn", label: "Spawn object" },
  { id: "gravity", label: "Gravity: on" },
  { id: "reset", label: "Reset" },
  { id: "planes", label: "Room outlines: on" },
];
const ctl = canvasPanel(768, 360, 0.5);
ctl.mesh.position.set(-0.55, 1.35, -0.55);
ctl.mesh.rotation.y = 0.5;
scene.add(ctl.mesh);
let hoverBtn = null, showRoom = true;
function drawControls() {
  const { ctx, w, h } = ctl;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "rgba(12,15,22,0.88)"; rr(ctx, 0, 0, w, h, 28); ctx.fill();
  ctx.fillStyle = "#e9edf5"; ctx.font = "600 34px system-ui, sans-serif"; ctx.fillText("Controls", 32, 56);
  BTN.forEach((b, i) => {
    const x = 32 + (i % 2) * 360, y = 88 + Math.floor(i / 2) * 128;
    b.rect = [x, y, 340, 108];
    ctx.fillStyle = b === hoverBtn ? "#6ea8ff" : "rgba(255,255,255,0.09)";
    rr(ctx, x, y, 340, 108, 18); ctx.fill();
    ctx.fillStyle = b === hoverBtn ? "#08111f" : "#e9edf5";
    ctx.font = "500 32px system-ui, sans-serif";
    ctx.fillText(b.label, x + 24, y + 66);
  });
  ctl.tex.needsUpdate = true;
}
function pressButton(b) {
  if (b.id === "spawn") {
    const p = new THREE.Vector3();
    camera.getWorldPosition(p);
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.getWorldQuaternion(new THREE.Quaternion()));
    makeThing(p.addScaledVector(dir, 0.45).add(new THREE.Vector3(0, 0.1, 0)));
  } else if (b.id === "gravity") {
    gravity = !gravity;
    b.label = "Gravity: " + (gravity ? "on" : "off");
    if (!gravity) for (const t of things) if (!t.userData.held) t.userData.v.set((Math.random() - 0.5) * 0.2, 0.25, (Math.random() - 0.5) * 0.2);
  } else if (b.id === "reset") {
    resetThings();
  } else if (b.id === "planes") {
    showRoom = !showRoom;
    b.label = "Room outlines: " + (showRoom ? "on" : "off");
    roomGroup.visible = showRoom;
  }
  drawControls();
}
function buttonAtUV(uv) {
  const x = uv.x * ctl.w, y = (1 - uv.y) * ctl.h;
  return BTN.find(b => b.rect && x >= b.rect[0] && x <= b.rect[0] + b.rect[2] && y >= b.rect[1] && y <= b.rect[1] + b.rect[3]) || null;
}

// live info panel
const info = canvasPanel(768, 420, 0.5);
info.mesh.position.set(0.6, 1.4, -0.6);
info.mesh.rotation.y = -0.5;
scene.add(info.mesh);
let fps = 0, frames = 0, fpsT = 0;
function drawInfo() {
  const { ctx, w, h } = info;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "rgba(12,15,22,0.88)"; rr(ctx, 0, 0, w, h, 28); ctx.fill();
  ctx.fillStyle = "#e9edf5"; ctx.font = "600 34px system-ui, sans-serif"; ctx.fillText("Session info", 32, 56);
  const s = renderer.xr.getSession();
  const rows = [];
  rows.push(["Mode", s ? (isAR ? "immersive-ar (passthrough)" : "immersive-vr") : "preview (no XR)"]);
  rows.push(["Frame rate", fps.toFixed(0) + " fps" + (s && s.frameRate ? " (display " + s.frameRate + " Hz)" : "")]);
  const inputs = s ? [...s.inputSources].map(i => i.handedness + ": " + (i.hand ? "hand" : "controller")) : [];
  rows.push(["Tracking", inputs.length ? inputs.join(", ") : "-"]);
  const feats = s && s.enabledFeatures ? [...s.enabledFeatures].filter(f => !/viewer|local$/.test(f)) : [];
  rows.push(["Features", feats.length ? feats.join(", ") : (s ? "(not reported)" : "-")]);
  if (isAR) rows.push(["Room", planeMap.size + " planes, " + meshMap.size + " meshes, floor y " + floorY.toFixed(2)]);
  rows.push(["Objects", things.length + (gravity ? ", gravity on" : ", floating")]);
  ctx.font = "26px system-ui, sans-serif";
  let y = 104;
  for (const [k, v] of rows) {
    ctx.fillStyle = "#98a2b3"; ctx.fillText(k, 32, y);
    ctx.fillStyle = "#e9edf5";
    const words = v.split(" "); let line = "", ly = y;
    for (const wd of words) {
      const test = line ? line + " " + wd : wd;
      if (ctx.measureText(test).width > 520 && line) { ctx.fillText(line, 210, ly); line = wd; ly += 32; } else line = test;
    }
    ctx.fillText(line, 210, ly);
    y = ly + 46;
  }
  info.tex.needsUpdate = true;
}

// ---------------- controllers + hands ----------------
const ctrlFactory = new XRControllerModelFactory();
const handFactory = new XRHandModelFactory();
const raycaster = new THREE.Raycaster();
const hands = [];
for (let i = 0; i < 2; i++) {
  const ctrl = renderer.xr.getController(i);       // target ray space
  const grip = renderer.xr.getControllerGrip(i);   // grip space (controller model)
  grip.add(ctrlFactory.createControllerModel(grip));
  const hand = renderer.xr.getHand(i);
  hand.add(handFactory.createHandModel(hand, "mesh"));
  const ray = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]),
    new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6 })
  );
  ray.scale.z = 3;
  ctrl.add(ray);
  const h = { i, ctrl, grip, hand, ray, source: null, held: null, hover: null, hist: [], reticle: null, hitSource: null, poking: false };
  ctrl.addEventListener("connected", e => { h.source = e.data; ray.visible = true; onInputConnected(h); });
  ctrl.addEventListener("disconnected", () => { dropHeld(h); h.source = null; h.hitSource?.cancel?.(); h.hitSource = null; });
  ctrl.addEventListener("selectstart", () => onSelectStart(h));
  ctrl.addEventListener("selectend", () => onSelectEnd(h));
  scene.add(ctrl, grip, hand);
  hands.push(h);
}

function pulse(h, strength, ms) {
  try {
    const act = h.source?.gamepad?.hapticActuators?.[0];
    if (act?.pulse) act.pulse(strength, ms);
  } catch (e) { /* no haptics on this input */ }
}
function pulseNearest(p, s, ms) {
  let best = null, bd = 0.6;
  for (const h of hands) if (h.source && !h.source.hand) { const d = h.grip.position.distanceTo(p); if (d < bd) { bd = d; best = h; } }
  if (best) pulse(best, s, ms);
}

// where a hand grabs from: pinch point for hands, grip for controllers
function grabPoint(h, out) {
  if (h.source?.hand) {
    const a = h.hand.joints["index-finger-tip"], b = h.hand.joints["thumb-tip"];
    if (a && b) return out.copy(a.position).add(b.position).multiplyScalar(0.5);
  }
  return h.grip.getWorldPosition(out);
}
function nearThing(p, maxD) {
  let best = null, bd = maxD;
  for (const t of things) { if (t.userData.held) continue; const d = t.position.distanceTo(p) - t.userData.r; if (d < bd) { bd = d; best = t; } }
  return best;
}
function rayHits(h) {
  h.ctrl.updateMatrixWorld();
  raycaster.ray.origin.setFromMatrixPosition(h.ctrl.matrixWorld);
  raycaster.ray.direction.set(0, 0, -1).applyQuaternion(h.ctrl.getWorldQuaternion(q));
  return raycaster.intersectObjects([ctl.mesh, ...things.filter(t => !t.userData.held)], false);
}

function onSelectStart(h) {
  // 1) press a panel button under the ray
  const hits = rayHits(h);
  if (hits.length && hits[0].object === ctl.mesh) {
    const b = buttonAtUV(hits[0].uv);
    if (b) { pressButton(b); pulse(h, 0.6, 40); }
    return;
  }
  // 2) grab something near the hand, else 3) along the ray
  let t = nearThing(grabPoint(h, tmp), 0.06);
  if (!t && hits.length) t = hits[0].object;
  if (t) {
    h.held = t;
    t.userData.held = h;
    t.userData.v.set(0, 0, 0); t.userData.w.set(0, 0, 0);
    (h.source?.hand ? h.ctrl : h.grip).attach(t);
    t.material.emissive.set(0x222222);
    h.hist.length = 0;
    pulse(h, 0.8, 60);
    return;
  }
  // 4) mixed reality: place a new object where the ray hits a real surface
  if (isAR && h.reticle?.visible) {
    const m = makeThing(h.reticle.position.clone());
    m.position.y += m.userData.r * 0.8;
    pulse(h, 0.5, 40);
  }
}
function onSelectEnd(h) { dropHeld(h); }
function dropHeld(h) {
  const t = h.held;
  if (!t) return;
  scene.attach(t);
  t.userData.held = null;
  t.material.emissive.set(0x000000);
  // throw: velocity from the last ~80 ms of hand movement
  if (h.hist.length >= 2) {
    const a = h.hist[0], b = h.hist[h.hist.length - 1];
    const dt = Math.max(0.016, (b.t - a.t) / 1000);
    t.userData.v.copy(b.p).sub(a.p).divideScalar(dt).multiplyScalar(1.1);
    t.userData.w.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(t.userData.v.length() * 3);
  }
  h.held = null;
  h.hist.length = 0;
}

function updateInputs(time) {
  for (const h of hands) {
    if (!h.source) continue;
    const isHand = !!h.source.hand;
    h.grip.visible = !isHand;
    // movement history for throwing
    if (h.held) {
      h.hist.push({ t: time, p: grabPoint(h, new THREE.Vector3()) });
      while (h.hist.length > 2 && time - h.hist[0].t > 80) h.hist.shift();
    }
    // hover: ray to panel / objects
    const hits = h.held ? [] : rayHits(h);
    const first = hits[0];
    h.ray.scale.z = first ? first.distance : 3;
    let nb = null;
    if (first && first.object === ctl.mesh) nb = buttonAtUV(first.uv);
    const nh = first && first.object !== ctl.mesh ? first.object : null;
    if (nh !== h.hover) {
      if (h.hover && !h.hover.userData.held) h.hover.material.emissive.set(0x000000);
      if (nh) { nh.material.emissive.set(0x111111); pulse(h, 0.2, 15); }
      h.hover = nh;
    }
    // finger poke on the panel (hands): index tip close to the panel plane
    if (isHand) {
      const tip = h.hand.joints["index-finger-tip"];
      if (tip) {
        const local = ctl.mesh.worldToLocal(tip.getWorldPosition(tmp2));
        const pw = ctl.mesh.geometry.parameters.width, ph = ctl.mesh.geometry.parameters.height;
        const inside = Math.abs(local.x) < pw / 2 && Math.abs(local.y) < ph / 2;
        if (inside && Math.abs(local.z) < 0.015) {
          const b = buttonAtUV(new THREE.Vector2(local.x / pw + 0.5, local.y / ph + 0.5));
          if (b) nb = b;
          if (b && !h.poking) { h.poking = true; pressButton(b); }
        } else if (!inside || local.z > 0.03) h.poking = false;
      }
    }
    if (nb !== hoverBtn && (nb || hands.every(o => o === h || !o.source))) { hoverBtn = nb; drawControls(); }
  }
}

// ---------------- mixed reality: hit-test, planes, meshes ----------------
let isAR = false;
const roomGroup = new THREE.Group();
scene.add(roomGroup);
const planeMap = new Map(), meshMap = new Map();
const planeMat = new THREE.LineBasicMaterial({ color: 0x6ea8ff, transparent: true, opacity: 0.8 });
const meshMat = new THREE.MeshBasicMaterial({ color: 0x5fd39a, wireframe: true, transparent: true, opacity: 0.18 });

function makeReticle() {
  const r = new THREE.Mesh(new THREE.RingGeometry(0.035, 0.05, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  r.matrixAutoUpdate = false; r.visible = false;
  scene.add(r);
  return r;
}
async function onInputConnected(h) {
  const s = renderer.xr.getSession();
  if (!isAR || !s || !s.requestHitTestSource || h.hitSource) return;
  try {
    h.hitSource = await s.requestHitTestSource({ space: h.source.targetRaySpace });
    if (!h.reticle) h.reticle = makeReticle();
  } catch (e) { console.warn("hit-test", e); }
}

function updateRoom(frame, ref) {
  // planes
  const seen = new Set();
  let lowest = Infinity;
  if (frame.detectedPlanes) {
    for (const plane of frame.detectedPlanes) {
      seen.add(plane);
      let rec = planeMap.get(plane);
      if (!rec || rec.t !== plane.lastChangedTime) {
        if (rec) { roomGroup.remove(rec.obj); rec.obj.geometry.dispose(); }
        const pts = plane.polygon.map(p => new THREE.Vector3(p.x, p.y, p.z));
        pts.push(pts[0].clone());
        const obj = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), planeMat);
        obj.matrixAutoUpdate = false;
        roomGroup.add(obj);
        rec = { obj, t: plane.lastChangedTime };
        planeMap.set(plane, rec);
      }
      const pose = frame.getPose(plane.planeSpace, ref);
      if (pose) {
        rec.obj.matrix.fromArray(pose.transform.matrix);
        if (plane.orientation === "horizontal" && pose.transform.position.y < lowest) lowest = pose.transform.position.y;
      }
    }
    for (const [p, rec] of planeMap) if (!seen.has(p)) { roomGroup.remove(rec.obj); rec.obj.geometry.dispose(); planeMap.delete(p); }
  }
  if (lowest < 0.5) floorY = lowest;
  // room mesh
  if (frame.detectedMeshes) {
    const seenM = new Set();
    for (const m of frame.detectedMeshes) {
      seenM.add(m);
      let rec = meshMap.get(m);
      if (!rec || rec.t !== m.lastChangedTime) {
        if (rec) { roomGroup.remove(rec.obj); rec.obj.geometry.dispose(); }
        const g = new THREE.BufferGeometry();
        g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(m.vertices), 3));
        g.setIndex(new THREE.BufferAttribute(new Uint32Array(m.indices), 1));
        const obj = new THREE.Mesh(g, meshMat);
        obj.matrixAutoUpdate = false;
        roomGroup.add(obj);
        rec = { obj, t: m.lastChangedTime };
        meshMap.set(m, rec);
      }
      const pose = frame.getPose(m.meshSpace, ref);
      if (pose) rec.obj.matrix.fromArray(pose.transform.matrix);
    }
    for (const [m, rec] of meshMap) if (!seenM.has(m)) { roomGroup.remove(rec.obj); rec.obj.geometry.dispose(); meshMap.delete(m); }
  }
  // hit-test reticles
  for (const h of hands) {
    if (!h.hitSource || !h.reticle) continue;
    const res = frame.getHitTestResults(h.hitSource);
    const pose = res.length ? res[0].getPose(ref) : null;
    h.reticle.visible = !!pose && !h.held;
    if (pose) h.reticle.matrix.fromArray(pose.transform.matrix), h.reticle.position.setFromMatrixPosition(h.reticle.matrix);
  }
}

// ---------------- sessions ----------------
async function startSession(mode) {
  const opts = mode === "immersive-ar"
    ? { requiredFeatures: ["local-floor"], optionalFeatures: ["hit-test", "hand-tracking", "plane-detection", "mesh-detection", "anchors"] }
    : { requiredFeatures: ["local-floor"], optionalFeatures: ["bounded-floor", "hand-tracking"] };
  try {
    const s = await navigator.xr.requestSession(mode, opts);
    isAR = mode === "immersive-ar";
    vrRoom.visible = !isAR;
    scene.background = null;
    renderer.setClearAlpha(isAR ? 0 : 1);
    floorY = 0;
    // panels and objects in front of the user, table height in AR = 0.9 m in front
    if (isAR) {
      resetThingsAR();
    }
    s.addEventListener("end", onSessionEnd);
    await renderer.xr.setSession(s);
    document.getElementById("ui").style.display = "none";
  } catch (e) {
    hint.textContent = "Could not start " + mode + ": " + e.message;
  }
}
function resetThingsAR() {
  for (const t of things.splice(0)) { t.parent?.remove(t); t.geometry.dispose(); t.material.dispose(); }
  spawnCount = 0;
  for (let i = 0; i < 4; i++) makeThing(new THREE.Vector3(-0.3 + i * 0.2, 1.1, -0.6));
  gravity = false; BTN[1].label = "Gravity: off"; drawControls();
}
function onSessionEnd() {
  isAR = false;
  vrRoom.visible = true;
  renderer.setClearAlpha(1);
  for (const h of hands) { dropHeld(h); h.hitSource = null; if (h.reticle) h.reticle.visible = false; }
  for (const [, rec] of planeMap) roomGroup.remove(rec.obj);
  for (const [, rec] of meshMap) roomGroup.remove(rec.obj);
  planeMap.clear(); meshMap.clear();
  gravity = true; BTN[1].label = "Gravity: on";
  resetThings(); drawControls();
  document.getElementById("ui").style.display = "";
}

// ---------------- capability check (page) ----------------
const capsEl = document.getElementById("caps");
const hint = document.getElementById("hint");
const btnVR = document.getElementById("btnVR"), btnAR = document.getElementById("btnAR");
function cap(label, state) {
  const li = document.createElement("li");
  li.className = state === true ? "yes" : state === false ? "no" : "maybe";
  li.innerHTML = '<span class="dot"></span><span></span>';
  li.lastChild.textContent = label + (state === null ? " (checked when you enter)" : "");
  capsEl.appendChild(li);
}
async function checkCaps() {
  const secure = window.isSecureContext;
  const xr = "xr" in navigator;
  cap("Secure page (https)", secure);
  cap("WebXR API", xr);
  let vr = false, ar = false;
  if (xr) {
    try { vr = await navigator.xr.isSessionSupported("immersive-vr"); } catch (e) {}
    try { ar = await navigator.xr.isSessionSupported("immersive-ar"); } catch (e) {}
  }
  cap("Immersive VR", vr);
  cap("Mixed reality (passthrough)", ar);
  const any = vr || ar;
  for (const f of ["Controllers + haptics", "Hand tracking", "Hit-test", "Plane detection", "Room mesh"]) cap(f, any ? null : false);
  btnVR.disabled = !vr; btnAR.disabled = !ar;
  hint.textContent = any
    ? "Ready. Put the headset on and press a button."
    : (xr ? "This device has no headset connected: you are seeing the desktop preview." : "No WebXR here: open this page in the Meta Quest Browser. Below is the desktop preview.");
}
btnVR.addEventListener("click", () => startSession("immersive-vr"));
btnAR.addEventListener("click", () => startSession("immersive-ar"));

// desktop preview: click an object to toss it
canvas.addEventListener("pointerdown", e => {
  if (renderer.xr.isPresenting) return;
  const p = new THREE.Vector2((e.clientX / innerWidth) * 2 - 1, -(e.clientY / innerHeight) * 2 + 1);
  raycaster.setFromCamera(p, camera);
  const hit = raycaster.intersectObjects([ctl.mesh, ...things], false)[0];
  if (!hit) return;
  if (hit.object === ctl.mesh) { const b = buttonAtUV(hit.uv); if (b) pressButton(b); return; }
  hit.object.userData.v.set((Math.random() - 0.5) * 0.8, 3.2, (Math.random() - 0.5) * 0.8);
  hit.object.userData.w.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
});

addEventListener("resize", () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// ---------------- loop ----------------
resetThings();
drawControls();
drawInfo();
checkCaps();
const clock = new THREE.Clock();
renderer.setAnimationLoop((time, frame) => {
  const dt = Math.min(clock.getDelta(), 1 / 30);
  frames++;
  if (time - fpsT > 500) { fps = frames * 1000 / (time - fpsT); frames = 0; fpsT = time; drawInfo(); }
  if (frame && isAR) updateRoom(frame, renderer.xr.getReferenceSpace());
  if (renderer.xr.isPresenting) updateInputs(time);
  else orbit.update();
  stepPhysics(dt);
  renderer.render(scene, camera);
});
