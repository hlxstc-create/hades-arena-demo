/* iso3d.js — 2.5D/3D 场景（three.js 真 3D · 真骨骼模型）
 *
 * 这一版解决四件事：
 *   ① 空气墙 = 视觉墙（对称）。上一版碰撞区是 26.16 × 15.38 的长方形，
 *      视觉墙却是正方形 -> 纵向被拦得早得多，手感"摸不到墙"。
 *   ② 调亮 / 人像放大 / 围墙加高（上一版太暗太小，像验证品）
 *   ③ BOSS 双技能：冲撞（地面长条预警）+ 踏地（地面扩散圆）
 *   ④ 真 3D 骨骼模型（KayKit CC0 · Knight/Mage/Rogue_Hooded）替代 2D 立牌
 *
 * 战斗仍然全部跑 combat.js —— 本文件只负责"画"，与 2D 版共用同一份内核。
 */
import * as THREE from "three";
import { GLTFLoader } from "./vendor/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "./vendor/utils/SkeletonUtils.js";

// ===== 视角常量 =====
const ISO_ELEV = Math.atan(1 / Math.SQRT2);      // 35.264° 真等距仰角
const ISO_AZIM = Math.PI / 4;                     // 45° 方位
const VIEW_BASE = 12.2;                           // 桌面正交半高（变小 = 拉近）
let VIEW = VIEW_BASE;
const W2S = 26;                                   // 战斗世界单位 -> 3D 单位

// 竖屏时保证至少 16.4 世界单位宽，场地不至于只剩一条缝；同时不放大横屏。
function viewHalf() {
  const a = window.innerWidth / Math.max(1, window.innerHeight);
  return a < 0.8 ? Math.max(VIEW_BASE, 8.2 / a) : VIEW_BASE;
}
function coarsePointer() {
  return (window.matchMedia && matchMedia("(pointer: coarse)").matches) || (navigator.maxTouchPoints || 0) > 0;
}
if (coarsePointer()) document.body.classList.add("touch-mode");
addEventListener("pointerdown", e => { if (e.pointerType === "touch") document.body.classList.add("touch-mode"); }, true);

// ===== 场地尺寸（空气墙与视觉墙同源，从这一组常量推导）=====
const WALL_R = 15.5;                              // 围墙中线
const WALL_T = 1.4;                               // 围墙厚度
const WALL_H = 2.8;                               // 围墙高度
const WALL_INNER = WALL_R - WALL_T / 2;           // 14.8  内侧面
const PLAYER_STOP_W = WALL_INNER - 0.35;          // 14.45 玩家中心最远（模型恰好贴住墙）
// combat.js 里玩家会被 clamp 到 bounds ± 20（战斗单位），所以这里补上那 20
const BOUND = Math.round(PLAYER_STOP_W * W2S + 20);

// ===== 角色高度（3D 单位）=====
const HERO_H = 2.6, MOB_H = 2.3, BOSS_H = 4.3;
// KayKit 的模型视觉正面是 +Z（已用 face=45deg 面朝相机取证：-Z 朝向相机时看到的是后背）。
// 所以要让正面指向 apply 方向 (cos f, sin f)：Ry(theta)*(0,0,1) = (sin, cos) -> theta = PI/2 - f
const YAW_FIX = Math.PI / 2;

let renderer, scene, camera, sun, clock;
let W = null;
let rainPts = null; const rainVel = [];
const wrap = document.getElementById("wrap");

// ===== 可玩性参数（页面侧；战斗数值仍由 combat.js 决定）=====
const PLAY = {
  maxHp: 100,          // Hades 基础 50，这里放宽一倍便于试玩
  roomEnemies: 4,
  roomGrowth: 1,
  bossEvery: 3         // 每 3 间出一个 BOSS
};
// Hades 没有"受击后无敌帧"：防御靠闪避的无敌帧。受击不再白送无敌。

// ===== three 起步 =====
function initThree() {
  renderer = new THREE.WebGLRenderer({ antialias: true });
  const handheld = coarsePointer() || window.innerWidth <= 600;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, handheld ? 1.5 : 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  if (renderer.outputColorSpace !== undefined) renderer.outputColorSpace = THREE.SRGBColorSpace;
  wrap.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1b2532);   // 比上一版亮
  scene.fog = new THREE.Fog(0x1b2532, 46, 104);

  VIEW = viewHalf();
  const aspect = window.innerWidth / window.innerHeight;
  camera = new THREE.OrthographicCamera(-VIEW * aspect, VIEW * aspect, VIEW, -VIEW, 0.1, 400);

  // 主光（暖色，低角度 -> 阴影有方向感）
  sun = new THREE.DirectionalLight(0xffe6c4, 2.5);
  sun.position.set(11, 20, 8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(handheld ? 1024 : 2048, handheld ? 1024 : 2048);
  const sc = sun.shadow.camera;
  sc.left = -26; sc.right = 26; sc.top = 26; sc.bottom = -26; sc.near = 1; sc.far = 80;
  sun.shadow.bias = -0.0009;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  scene.add(new THREE.HemisphereLight(0xa8c4e8, 0x4a4438, 1.15));   // 环境提亮
  scene.add(new THREE.AmbientLight(0xffffff, 0.34));
  clock = new THREE.Clock();
}

function tex(url, rx, ry) {
  const t = new THREE.TextureLoader().load(url);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(rx || 1, ry || 1);
  if (renderer && renderer.capabilities) t.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return t;
}

let LANT = [];
let WALLS = [];      // 相机侧墙体淡出用

function buildScene() {
  // 地面
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240),
    new THREE.MeshStandardMaterial({ map: tex("assets/img/bgstone2.png", 18, 18), roughness: .82, metalness: .05 })
  );
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  scene.add(ground);

  // 围墙（加高 + 顶部压条）—— 每面墙独立材质，便于单独淡出
  const wTex = tex("assets/img/stoneblock5.png", 6, 1);
  const capBase = new THREE.MeshStandardMaterial({ color: 0x6b727c, roughness: .7 });
  WALLS = [];
  [[0, -WALL_R, WALL_R * 2 + WALL_T, WALL_T, "z", -1],
   [0, WALL_R, WALL_R * 2 + WALL_T, WALL_T, "z", 1],
   [-WALL_R, 0, WALL_T, WALL_R * 2 + WALL_T, "x", -1],
   [WALL_R, 0, WALL_T, WALL_R * 2 + WALL_T, "x", 1]]
    .forEach(([x, z, w, d, axis, side]) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, WALL_H, d),
        new THREE.MeshStandardMaterial({ map: wTex, roughness: .88 }));
      m.position.set(x, WALL_H / 2, z);
      m.castShadow = true; m.receiveShadow = true; scene.add(m);
      const cap = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, 0.22, d + 0.12), capBase.clone());
      cap.position.set(x, WALL_H + 0.11, z);
      cap.castShadow = true; scene.add(cap);
      WALLS.push({ axis, side, parts: [m, cap] });
    });

  // 石灯（三处封印，暖光点）
  LANT = [];
  [[-11, -4], [0, -11], [10, 7]].forEach(p => {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(.2, .26, 2.6, 10),
      new THREE.MeshStandardMaterial({ color: 0x40424a, roughness: .8 }));
    post.position.set(p[0], 1.3, p[1]); post.castShadow = true; scene.add(post);
    const lampMat = new THREE.MeshStandardMaterial({ color: 0x6a4a2a, emissive: 0xffa54a, emissiveIntensity: 2.6, roughness: .4 });
    const head = new THREE.Mesh(new THREE.IcosahedronGeometry(.46, 1), lampMat);
    head.position.set(p[0], 2.8, p[1]); scene.add(head);
    const pl = new THREE.PointLight(0xffb066, 3.0, 17, 2);
    pl.position.set(p[0], 2.9, p[1]); scene.add(pl);
    LANT.push({ head, mat: lampMat, light: pl });
  });

  // 木桶 / 书架
  const bMat = new THREE.MeshStandardMaterial({ map: tex("assets/img/barrel.png", 1, 1), roughness: .8 });
  [[-12.4, 10.2], [12.4, -10.2], [-6, 12.4], [7, 12.4]].forEach(p => {
    const b = new THREE.Mesh(new THREE.CylinderGeometry(.55, .62, 1.1, 14), bMat);
    b.position.set(p[0], .55, p[1]); b.castShadow = true; b.receiveShadow = true; scene.add(b);
  });
  const sMat = new THREE.MeshStandardMaterial({ map: tex("assets/img/stuff1.png", 1, 1), roughness: .85 });
  [[-13.4, -13.4], [13.4, 13.4]].forEach(p => {
    const b = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.5, .85), sMat);
    b.position.set(p[0], 1.25, p[1]); b.castShadow = true; b.receiveShadow = true; scene.add(b);
  });
}

// ===== 地面预警（BOSS 双技能的可读性核心）=====
let tele = {};
function buildTelegraphs() {
  const mk = (color, op) => new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide
  });
  // 冲撞：长条
  const pivot = new THREE.Object3D();
  const stripLenW = 340 / W2S, stripWidW = 86 / W2S;
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(stripWidW, stripLenW), mk(0xff5a3c, .30));
  strip.rotation.x = Math.PI / 2;
  strip.position.set(0, 0.04, stripLenW / 2);
  const edge = new THREE.Mesh(new THREE.PlaneGeometry(stripWidW + .14, stripLenW + .14), mk(0xffb08a, .34));
  edge.rotation.x = Math.PI / 2;
  edge.position.set(0, 0.032, stripLenW / 2);
  pivot.add(edge); pivot.add(strip);
  pivot.visible = false;
  scene.add(pivot);

  // 踏地：扩散圆（半径 1，用 scale 表示实时半径）
  const circ = new THREE.Mesh(new THREE.CircleGeometry(1, 72), mk(0xff3c50, .26));
  circ.rotation.x = -Math.PI / 2;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 72), mk(0xff8a9a, .55));
  ring.rotation.x = -Math.PI / 2;
  circ.visible = false; ring.visible = false;
  scene.add(circ); scene.add(ring);

  tele = { pivot, strip, edge, circ, ring, stripLenW, stripWidW };
}

// ===== 雨 =====
function buildRain() {
  const N = 2000;
  const pos = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    pos[i * 3] = (Math.random() - .5) * 46;
    pos[i * 3 + 1] = Math.random() * 24;
    pos[i * 3 + 2] = (Math.random() - .5) * 46;
    rainVel.push(10 + Math.random() * 8);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  rainPts = new THREE.Points(g, new THREE.PointsMaterial({
    color: 0xcfe2f6, size: .075, transparent: true, opacity: .42, depthWrite: false
  }));
  scene.add(rainPts);
}

// ===== 模型 =====
const CLIPS = {
  idle: ["Idle"],
  walk: ["Walking_A", "Walking_B"],
  run: ["Running_A", "Running_B"],
  block: ["Blocking", "Block"],
  attack: ["1H_Melee_Attack_Slice_Diagonal", "1H_Melee_Attack_Chop"],
  dodge: ["Dodge_Forward", "Dodge_Left"],
  stab: ["1H_Melee_Attack_Stab", "1H_Melee_Attack_Chop"],
  hit: ["Hit_A", "Hit_B"],
  death: ["Death_A", "Death_B"],
  cast: ["Spellcast_Raise", "Spellcasting"],
  spin: ["2H_Melee_Attack_Spin", "2H_Melee_Attack_Spinning"],
  brace: ["2H_Melee_Idle", "Blocking"]
};
const GLB = {};
let modelsReady = false;

async function loadModels() {
  const loader = new GLTFLoader();
  const files = { knight: "assets/models/Knight.glb", rogue: "assets/models/Rogue_Hooded.glb", mage: "assets/models/Mage.glb" };
  const out = await Promise.all(Object.entries(files).map(([k, url]) =>
    new Promise((res, rej) => loader.load(url, g => res([k, g]), undefined, e => rej(e)))
  ));
  for (const [k, g] of out) {
    const map = {};
    for (const [key, names] of Object.entries(CLIPS)) {
      let c = null;
      for (const n of names) { c = g.animations.find(a => a.name === n); if (c) break; }
      map[key] = c || null;
    }
    GLB[k] = { scene: g.scene, anims: g.animations, clips: map };
  }
  modelsReady = true;
}

// 取一个独立实例（SkeletonUtils 重建骨架；否则所有克隆共用一副骨头）
function makeActor(kind, targetH, tint) {
  const src = GLB[kind];
  const holder = new THREE.Object3D();
  if (!src) { holder.userData.billboard = true; return holder; }
  const root = cloneSkinned(src.scene);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3(); box.getSize(size);
  root.scale.setScalar(targetH / (size.y || 1));
  const box2 = new THREE.Box3().setFromObject(root);
  root.position.y = -box2.min.y;                       // 脚踩地
  root.traverse(o => {
    if (o.isMesh) {
      o.castShadow = true; o.receiveShadow = true;
      o.frustumCulled = false;
      o.material = o.material.clone();
      o.material.emissive = new THREE.Color(0x000000);
      if (tint && tint !== 0xffffff && o.material.color) o.material.color.multiply(new THREE.Color(tint));
    }
  });
  const mixer = new THREE.AnimationMixer(root);
  holder.add(root);
  holder.userData = { root, mixer, clips: src.clips, cur: null, curKey: "", oneShotUntil: 0, dead: false, kind };
  return holder;
}

function play(actor, clip, opt) {
  opt = opt || {};
  const u = actor.userData;
  if (!u.mixer || !clip) return;
  const key = clip.name + (opt.once ? "#once" : "");
  if (u.curKey === key && !opt.restart) { if (u.cur) u.cur.timeScale = opt.timeScale || 1; return; }
  const next = u.mixer.clipAction(clip);
  next.enabled = true;
  next.setEffectiveWeight(1);
  next.setLoop(opt.once ? THREE.LoopOnce : THREE.LoopRepeat, opt.once ? 1 : Infinity);
  next.clampWhenFinished = !!opt.once;
  next.timeScale = opt.timeScale || 1;
  next.reset();
  const fade = opt.fade === undefined ? 0.14 : opt.fade;
  if (u.cur && u.cur !== next) u.cur.fadeOut(fade);
  next.fadeIn(fade).play();
  u.cur = next; u.curKey = key;
}

function setActorOpacity(a, o) {
  const u = a.userData;
  if (!u.root) return;
  u.root.traverse(m => {
    if (!m.isMesh || !m.material) return;
    const wantT = o < 0.999;
    if (m.material.transparent !== wantT) { m.material.transparent = wantT; m.material.needsUpdate = true; }
    m.material.opacity = o;
    m.material.depthWrite = !wantT;
  });
}

function flash(actor, amount) {
  const u = actor.userData;
  if (!u.root) return;
  u.root.traverse(o => { if (o.isMesh && o.material && o.material.emissive) o.material.emissive.setScalar(amount); });
}

// ===== 世界 / 房间 =====
let room = 0, prevHp = 0, cleared = false, dead = false;
const actors = new Map();     // entity -> holder
let heroActor = null;

function nextRoom() { room++; reset(false); }

function reset(full) {
  if (full) { room = 0; actors.forEach(a => a.parent && a.parent.remove(a)); actors.clear(); }
  W = JH.makeWorld({ bounds: { x0: -BOUND, y0: -BOUND, x1: BOUND, y1: BOUND } });
  W.player.hpMax = PLAY.maxHp; W.player.hp = PLAY.maxHp;

  const isBossRoom = (room + 1) % PLAY.bossEvery === 0;
  if (isBossRoom) {
    JH.spawnEnemy(W, 0, -220, "boss");
    for (let i = 0; i < 2; i++) JH.spawnEnemy(W, -260 + i * 520, 200, "light");
  } else {
    const n = PLAY.roomEnemies + room * PLAY.roomGrowth;
    const ring = [[-14.2, -5], [-8, 11.5], [7, -12.4], [13.4, 4], [-2, 13.4], [12.4, 12.4], [-13.4, -12.4], [4, -13.4]];
    for (let i = 0; i < n; i++) {
      const s = ring[i % ring.length];
      const j = i >= ring.length ? 70 : 0;
      const kind = (i === 2 && n > 3) ? "heavy" : (i === 5 ? "ranged" : "light");
      JH.spawnEnemy(W, s[0] * W2S + j, s[1] * W2S - j, kind);
    }
  }
  prevHp = W.player.hp; cleared = false; dead = false;
  camSnapToPlayer();
  hud.center.className = ""; hud.center.dataset.set = "";
  hud.center.innerHTML = "";
  // 英雄
  if (modelsReady && !heroActor) { heroActor = makeActor("knight", HERO_H); scene.add(heroActor); }   // 英雄 = 银甲骑士（近景验证最佳）
}
function spawnBossNow() {
  JH.spawnEnemy(W, 0, -260, "boss");
  return true;
}

// ===== 输入 =====
const keys = Object.create(null); let edge = {};
const mouse = { x: 0, y: 0 }; const btn = { l: false, r: false, lEdge: false, rEdge: false };
addEventListener("keydown", e => {
  const k = e.key.toLowerCase();
  if (e.key === " ") e.preventDefault();
  if (!keys[k]) edge[k] = true;
  keys[k] = true;
  if (k === "r") { if (cleared) nextRoom(); else reset(true); }
  if (k === "b") spawnBossNow();
}, { passive: false });
addEventListener("keyup", e => keys[e.key.toLowerCase()] = false);
addEventListener("contextmenu", e => e.preventDefault());
addEventListener("mousemove", e => { mouse.x = e.clientX; mouse.y = e.clientY; });
addEventListener("mousedown", e => {
  if (e.button === 0) { btn.l = true; btn.lEdge = true; }
  if (e.button === 2) { btn.r = true; btn.rEdge = true; }
});
addEventListener("mouseup", e => { if (e.button === 0) btn.l = false; if (e.button === 2) btn.r = false; });

// ===== 触屏：左摇杆 + 右按钮（pointer events，支持多指：左手移动 + 右手攻击）=====
const touchState = { joyX: 0, joyY: 0, attack: false };
const isTouchMode = () => document.body.classList.contains("touch-mode");

function setupTouchControls() {
  const zone = document.getElementById("joyZone"), knob = document.getElementById("joyKnob");
  if (!zone || !knob) return;
  let joyPid = null;
  const setJoy = e => {
    const b = zone.getBoundingClientRect();
    let dx = e.clientX - (b.left + b.width / 2), dy = e.clientY - (b.top + b.height / 2);
    const max = b.width * 0.37, L = Math.hypot(dx, dy);
    if (L > max) { dx *= max / L; dy *= max / L; }
    touchState.joyX = dx / max; touchState.joyY = dy / max;
    knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
  };
  zone.addEventListener("pointerdown", e => {
    e.preventDefault();
    if (joyPid !== null) return;
    joyPid = e.pointerId;
    try { zone.setPointerCapture(e.pointerId); } catch (err) {}
    zone.classList.add("active"); setJoy(e);
  });
  zone.addEventListener("pointermove", e => { if (e.pointerId === joyPid) { e.preventDefault(); setJoy(e); } });
  const endJoy = e => {
    if (e.pointerId !== joyPid) return;
    joyPid = null; touchState.joyX = 0; touchState.joyY = 0;
    zone.classList.remove("active"); knob.style.transform = "translate(0px, 0px)";
  };
  ["pointerup", "pointercancel", "lostpointercapture"].forEach(n => zone.addEventListener(n, endJoy));

  document.querySelectorAll(".tbtn").forEach(el => {
    const act = el.dataset.act; let pid = null;
    el.addEventListener("pointerdown", e => {
      e.preventDefault();
      pid = e.pointerId; el.classList.add("pressed");
      try { el.setPointerCapture(e.pointerId); } catch (err) {}
      if (act === "attack") { touchState.attack = true; btn.lEdge = true; }
      else if (act === "dash") edge[" "] = true;
      else if (act === "cast") btn.rEdge = true;
      else if (act === "special") edge["q"] = true;
      else if (act === "call") edge["f"] = true;
    });
    const end = e => {
      if (e.pointerId !== pid) return;
      if (act === "attack") touchState.attack = false;
      el.classList.remove("pressed"); pid = null;
    };
    ["pointerup", "pointercancel", "lostpointercapture"].forEach(n => el.addEventListener(n, end));
  });
  // 切后台/失焦时指针不会补发 pointerup：清掉按住状态，回来不会自己一路砍或走。
  const resetTouch = () => {
    touchState.joyX = 0; touchState.joyY = 0; touchState.attack = false;
    joyPid = null; zone.classList.remove("active"); knob.style.transform = "translate(0px, 0px)";
    document.querySelectorAll(".tbtn.pressed").forEach(el => el.classList.remove("pressed"));
  };
  addEventListener("blur", resetTouch);
  document.addEventListener("visibilitychange", () => { if (document.hidden) resetTouch(); });
  addEventListener("gesturestart", e => e.preventDefault(), { passive: false });
  addEventListener("touchmove", e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
}

function aimToWorld() {
  if (!camera) return null;
  const ndc = new THREE.Vector3((mouse.x / innerWidth) * 2 - 1, -(mouse.y / (innerHeight)) * 2 + 1, .5);
  ndc.unproject(camera);
  const dir = ndc.sub(camera.position).normalize();
  if (Math.abs(dir.y) < 1e-4) return null;
  const p = camera.position.clone().add(dir.multiplyScalar(-camera.position.y / dir.y));
  return { x: p.x * W2S, y: p.z * W2S };
}
const K = 0.7071067811865476;      // 1/√2

// 屏幕偏移 -> 世界方向（只取方向，尺度无关）。
// 由等距基推导：地面点 (x,0,z) 投到屏幕为 sx=0.7071(x-z), sy=-0.4082(x+z)，反解即下式。
// 用它做瞄准 —— 不含角色位置，所以【移动不会带动转向】。
function camDiag() {
  // 探针在 rAF 之外同步跑，headless 下 rAF 在出帧前不执行 -> 这里先手动推一帧，
  // 否则会读到还没摆过的相机 (0,0,0)（那是假象，不是 bug）。
  if (W && !camFrozen) updateCamera(1 / 60);
  const ndc = new THREE.Vector3(0.56, 0, 0.5);
  ndc.unproject(camera);
  const dir = ndc.clone().sub(camera.position).normalize();
  return {
    frozen: camFrozen,
    camPos: camera.position.toArray().map(v => +v.toFixed(3)),
    camQuat: camera.quaternion.toArray().map(v => +v.toFixed(4)),
    raysY: +dir.y.toFixed(5),
    unproj: [+ndc.x.toFixed(2), +ndc.y.toFixed(2), +ndc.z.toFixed(2)],
    aim: aimToWorld(),
    viewTop: +camera.top.toFixed(2), viewNear: camera.near, viewFar: camera.far,
    innerW: innerWidth, innerH: innerHeight,
    focus: [+focus.x.toFixed(2), +focus.z.toFixed(2)]
  };
}

function aimDirWorld() {
  const cx = innerWidth / 2, cy = (innerHeight) / 2;
  const dxs = mouse.x - cx;
  const dys = -(mouse.y - cy);                 // 屏幕上方为正
  const ax = 1.4142135624 * dxs;
  const ay = -2.4494897428 * dys;
  let wx = (ax + ay) / 2, wz = (-ax + ay) / 2;
  const L = Math.hypot(wx, wz);
  if (L < 1e-6) return null;
  return { x: wx / L, y: wz / L };
}
function screenToWorldDir(x, y) {
  const wx = K * (x + y), wy = K * (-x + y), L = Math.hypot(wx, wy) || 1;
  return { x: wx / L, y: wy / L };
}
function nearestEnemyDir() {
  if (!W) return null;
  let best = null, bd = Infinity;
  for (const e of W.enemies) {
    if (e.dead) continue;
    const dx = e.x - W.player.x, dy = e.y - W.player.y, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = e; }
  }
  if (!best) return null;
  const dx = best.x - W.player.x, dy = best.y - W.player.y, L = Math.hypot(dx, dy) || 1;
  return { x: dx / L, y: dy / L };
}
function buildInput() {
  // 屏幕坐标（右正 / 下正）
  let ix = (keys["d"] || keys["arrowright"] ? 1 : 0) - (keys["a"] || keys["arrowleft"] ? 1 : 0);
  let iy = (keys["s"] || keys["arrowdown"] ? 1 : 0) - (keys["w"] || keys["arrowup"] ? 1 : 0);
  const jl = Math.hypot(touchState.joyX, touchState.joyY);
  if (jl > 0.01) {
    if (jl >= 0.16) { ix = touchState.joyX / jl; iy = touchState.joyY / jl; }
    else { ix = 0; iy = 0; }
  }
  // 屏幕 -> 世界：等距方位 45°，屏幕右 = world(+X,-Z)/√2，屏幕下 = world(+X,+Z)/√2
  // 这一步是"手感"的关键 —— Hades 按 W 是朝【屏幕上/远离相机】走，不是沿世界轴走。
  const wx = K * (ix + iy);
  const wy = K * (-ix + iy);
  // 触屏：有摇杆方向就用它瞄准；不动时自动朝最近敌人（手机上点「攻击」不会砍空气）
  let aimDir = aimDirWorld();
  if (isTouchMode()) {
    if (jl >= 0.16) aimDir = screenToWorldDir(touchState.joyX, touchState.joyY);
    else { const a = nearestEnemyDir(); if (a) aimDir = a; }
  }
  return {
    mx: wx, my: wy,
    aimDir,                       // 方向式瞄准（触屏：摇杆/自动索敌；桌面：鼠标）
    aim: aimToWorld(),            // 保留（closeup/kitTest 仍用点式）
    attack: btn.lEdge || touchState.attack, // 左键 Attack（触屏按住可连打）
    cast: btn.rEdge,                   // 右键 Cast（血石）
    special: edge["q"],                // Q Special（Nova Smash）
    dash: edge[" "],                   // 空格 Dash
    call: edge["f"]                    // F Call（神威）
  };
}

// ===== 实体 -> 演员 =====
// 从这个等距角看过去，只有 Knight 与 Mage 的剪影读得清（Rogue 的兜帽+披风会糊成一团）
function actorSpec(e) {
  if (e.boss) return { model: "knight", h: BOSS_H, tint: 0x9c3232 };          // 黑骑士 BOSS
  if (e.kind === "heavy") return { model: "mage", h: MOB_H * 1.2, tint: 0xffc0c0 };
  return { model: "mage", h: MOB_H, tint: 0xffffff };
}

function actorFor(e) {
  let a = actors.get(e);
  if (!a) {
    const sp = actorSpec(e);
    a = makeActor(sp.model, sp.h, sp.tint);
    scene.add(a);
    actors.set(e, a);
  }
  return a;
}

function syncActors(dt) {
  // 英雄
  if (heroActor) {
    const p = W.player;
    heroActor.visible = true;
    heroActor.position.set(p.x / W2S, 0, p.y / W2S);
    heroActor.rotation.y = YAW_FIX - p.face;
    heroActor.userData.mixer.update(dt);
    updateHeroAnim(dt);
    flash(heroActor, p.flash > 0 ? 0.7 : 0);
  }
  // 敌人
  const live = W.enemies.filter(e => !e.dead);
  const seen = new Set();
  for (const e of live) {
    seen.add(e);
    const a = actorFor(e);
    a.visible = true;
    a.position.set(e.x / W2S, 0, e.y / W2S);
    a.rotation.y = YAW_FIX - (e.face || 0);
    a.userData.mixer.update(dt);
    updateMobAnim(e, a, dt);
    flash(a, e.flash > 0 ? 0.8 : 0);
  }
  // 尸体：播死亡动作 -> 淡出下沉缩小（灰飞烟灭）
  // 注意：必须在这里调 updateMobAnim，否则 Death_A 从来没被 play() 过（旧代码就是漏了这步，
  // 尸体只是站着不动，所以"没有死亡动画"）。
  for (const [e, a] of actors) {
    if (e.dead !== true) continue;
    const u = a.userData;
    if (u.deathT === undefined) { u.deathT = 0; setActorOpacity(a, 1); }
    u.deathT += dt;
    u.mixer.update(dt);
    updateMobAnim(e, a, dt);
    if (u.deathT > 1.05) {
      const k = Math.min(1, (u.deathT - 1.05) / 0.80);      // 0..1 消散进度
      setActorOpacity(a, 1 - k);
      a.position.y = -k * 1.15;                             // 沉入地面
      a.scale.setScalar(Math.max(0.01, 1 - k * 0.45));      // 缩小 -> 灰飞
      a.visible = (1 - k) > 0.03;
    }
  }
  for (const [e, a] of actors) if (!seen.has(e) && !e.dead) { a.visible = false; }
  // 已消失的敌人清出池子
  for (const [e, a] of actors) {
    if (W.enemies.indexOf(e) < 0) { scene.remove(a); actors.delete(e); }
  }
}

function updateHeroAnim(dt) {
  const p = W.player, u = heroActor.userData;
  if (p.dead) { play(heroActor, u.clips.death, { once: true, restart: !u.dead, fade: .1 }); u.dead = true; return; }
  u.dead = false;

  // 神威释放
  if (p.callT > 0) { if (u.mCall !== 1) { u.mCall = 1; play(heroActor, u.clips.cast, { once: false, fade: .1 }); } return; }
  u.mCall = -1;
  // 闪避（最高优先级）—— 边沿触发一次
  if (p.dashT > 0) { if (u.mDash !== 1) { u.mDash = 1; play(heroActor, u.clips.dodge, { once: true, restart: true, fade: .05 }); } return; }
  u.mDash = -1;
  // Q 重击：起手用架式，落招用回旋斩
  if (p.novaPhase) {
    const k = p.novaPhase === "windup" ? 1 : 2;
    if (u.mNova !== k) { u.mNova = k; play(heroActor, p.novaPhase === "windup" ? u.clips.brace : u.clips.spin, { once: true, restart: true, fade: .06 }); }
    return;
  }
  u.mNova = -1;
  // 三连击（每段换一个 clip，第三段是突刺）
  if (p.atkPhase) {
    if (u.mAtk !== p.atkStep) {
      u.mAtk = p.atkStep;
      play(heroActor, p.atkStep === 2 ? u.clips.stab : u.clips.attack, { once: true, restart: true, fade: .05 });
    }
    return;
  }
  u.mAtk = -1;
  // 血石出手
  if (p.castCd > 0.15) { if (u.mCast !== 1) { u.mCast = 1; play(heroActor, u.clips.cast, { once: true, restart: true, fade: .05 }); } return; }
  u.mCast = -1;

  const sp = Math.hypot(p.vx, p.vy);
  if (sp > 150) play(heroActor, u.clips.run, { timeScale: Math.min(1.8, sp / 200) });
  else if (sp > 25) play(heroActor, u.clips.walk, { timeScale: Math.min(1.6, sp / 130) });
  else play(heroActor, u.clips.idle);
}

function updateMobAnim(e, a, dt) {
  const u = a.userData;
  if (e.dead) { play(a, u.clips.death, { once: true, restart: !u.dead, fade: .1 }); u.dead = true; return; }
  if (e.boss) {
    if (e.state === "windup_skill") {
      play(a, e.skill === "charge" ? u.clips.brace : u.clips.cast, { timeScale: 1.2, fade: .1 });
    } else if (e.state === "charging") {
      play(a, u.clips.run, { timeScale: 2.2, fade: .05 });
    } else if (e.state === "recover") {
      play(a, u.clips.spin, { once: true, fade: .08 });
    } else {
      play(a, u.clips.walk, { timeScale: 1.0 });
    }
    return;
  }
  if (e.state === "windup") { play(a, u.clips.attack, { once: true, restart: true, fade: .05 }); return; }
  if (e.walkStun > 0) { play(a, u.clips.hit, { once: true, fade: .08 }); return; }
  if (e.state === "chase") play(a, u.clips.walk, { timeScale: 1.1 });
  else play(a, u.clips.idle);
}

// ===== 相机 =====
// ===== 运镜：学 HADES（刚体机位 + 死区 + 限速）=====
// 旧写法是「相机位置每帧指数 lerp 追玩家」，三个毛病叠在一起：
//   ① 跟随滞后 -> 场景整体"游"，晕
//   ② 玩家出剑有 lunge、受击有击退，位移直接甩到相机上 -> 抖
//   ③ 帧 dt 一变 lerp 系数就变 -> 平移速度不均匀
// 现在：相机位置 = 焦点 + 固定偏移（刚体，零滞后、零抖动）；
//       只有玩家跑出死区圆，焦点才以「限速匀速」平移 —— 这就是 HADES 那种稳的来由。
// lim 要 >= (玩家最远 14.46 - deadR/√2)：否则贴角时角色会被推离画面中心超过一个死区
const CAM = { dist: 62, deadR: 4.0, maxSpeed: 5.5, lim: 12.6 };
const focus = { x: 0, z: 0 };

function camSnapToPlayer() { focus.x = W.player.x / W2S; focus.z = W.player.y / W2S; }

// ===== juice 层（2026-09-23 新增；参数取自 gamedev-skills/game-feel，结构精神取自 openai/skills develop-web-game）=====
// 全部为渲染层增量：不改战斗内核（hades.js 零改动 = 不碰承重墙）。
// 铁律（game-feel / screen-shake-effects）：冲击是相机【基础姿态之上的临时偏移】，结束归零，
// 绝不把偏移累加进世界位置。此处 base pose 每帧由 updateCamera 重设 -> 天然满足。
const juice = {
  trauma: 0,             // 0..1
  traumaDecay: 1.2,      // /s（game-feel 原值）
  reduceShake: false,    // 无障碍：关震屏
  reduceFlashing: false, // 无障碍：关闪白
  squashT: 0, squashDur: 0.18,
  flashT: 0,
  _parts: null, _audio: null, _baseScale: null,
  // 分级预算（small/medium/large）—— 对应 game-feel「一次满足的命中 = 5–8 个响应在 ~100ms 内叠加」
  tiers: {
    small:  { trauma: 0.15, parts: 6,  flash: false },
    medium: { trauma: 0.40, parts: 12, flash: false },
    large:  { trauma: 0.80, parts: 30, flash: true  }
  }
};
window.__juice = juice;   // 供 headless 断言用

// 音效：零素材依赖，WebAudio 合成；浏览器要求首次用户手势后才允许出声
function juiceUnlockAudio() {
  if (juice._audio) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) juice._audio = new Ctx();
  } catch (e) { juice._audio = null; }
}
addEventListener("pointerdown", juiceUnlockAudio);
addEventListener("keydown", juiceUnlockAudio);

function juiceSfx(kind) {
  const a = juice._audio; if (!a || a.state === "suspended") return;
  const t0 = a.currentTime;
  const o = a.createOscillator(), g = a.createGain();
  if (kind === "hit") { o.type = "square"; o.frequency.setValueAtTime(210, t0); o.frequency.exponentialRampToValueAtTime(90, t0 + 0.06); }
  else if (kind === "large") { o.type = "sawtooth"; o.frequency.setValueAtTime(320, t0); o.frequency.exponentialRampToValueAtTime(110, t0 + 0.09); }
  else { o.type = "triangle"; o.frequency.setValueAtTime(120, t0); o.frequency.exponentialRampToValueAtTime(60, t0 + 0.12); }
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(kind === "large" ? 0.22 : 0.12, t0 + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.13);
  o.connect(g); g.connect(a.destination);
  o.start(t0); o.stop(t0 + 0.15);
}

function juicePartsPool() {
  if (juice._parts) return juice._parts;
  if (!scene) return null;
  const N = 240;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(N * 3), 3));
  const mat = new THREE.PointsMaterial({ color: 0xffd7a0, size: 0.16, transparent: true, opacity: 0.95, depthWrite: false });
  juice._parts = new THREE.Points(geo, mat);
  juice._parts.frustumCulled = false;
  juice._parts.userData = { v: new Float32Array(N * 3), life: new Float32Array(N), head: 0, N: N };
  juice._parts.visible = false;
  scene.add(juice._parts);
  return juice._parts;
}

function juiceBurst(wx, wy, n) {          // 传世界坐标
  const P = juicePartsPool(); if (!P) return;
  const d = P.userData, arr = P.geometry.attributes.position.array;
  for (let k = 0; k < n; k++) {
    const i = d.head; d.head = (d.head + 1) % d.N;
    arr[i * 3] = wx; arr[i * 3 + 1] = 1.0; arr[i * 3 + 2] = wy;
    const a = Math.random() * Math.PI * 2, sp = 1.6 + Math.random() * 3.2;
    d.v[i * 3] = Math.cos(a) * sp; d.v[i * 3 + 1] = 2.2 + Math.random() * 2.6; d.v[i * 3 + 2] = Math.sin(a) * sp;
    d.life[i] = 0.42 + Math.random() * 0.30;
  }
  P.visible = true;
  P.geometry.attributes.position.needsUpdate = true;
}

function juiceHit(tier, wx, wy) {
  const T = juice.tiers[tier] || juice.tiers.small;
  if (!juice.reduceShake) juice.trauma = Math.min(1, juice.trauma + T.trauma);
  if (T.flash && !juice.reduceFlashing) juice.flashT = 0.06;
  if (heroActor && juice.squashT <= 0) juice._baseScale = heroActor.scale.clone();
  juice.squashT = juice.squashDur;
  if (T.parts) juiceBurst(wx, wy, T.parts);
  juiceSfx(tier === "large" ? "large" : "hit");
  return T;
}

// 受击扫描：靠 HP 差分探测命中（不改战斗内核）
const _hpMemo = new Map();
let _playerHpMemo = null;
function juiceScan() {
  if (!W) return;
  for (const e of W.enemies) {
    if (e.dead) { _hpMemo.delete(e); continue; }
    const prev = _hpMemo.get(e);
    if (prev !== undefined && e.hp < prev) {
      const dmg = prev - e.hp;
      juiceHit(dmg >= 45 ? "large" : (dmg >= 25 ? "medium" : "small"), e.x / W2S, e.y / W2S);
    }
    _hpMemo.set(e, e.hp);
  }
  if (_playerHpMemo !== null && W.player.hp < _playerHpMemo) {
    if (!juice.reduceShake) juice.trauma = Math.min(1, juice.trauma + 0.35);
    if (!juice.reduceFlashing) juice.flashT = 0.08;
    juiceSfx("large");
  }
  _playerHpMemo = W.player.hp;
}

function syncJuice(dt) {
  if (juice.trauma > 0) juice.trauma = Math.max(0, juice.trauma - juice.traumaDecay * dt);
  if (juice.squashT > 0) juice.squashT = Math.max(0, juice.squashT - dt);
  if (juice.flashT > 0) juice.flashT = Math.max(0, juice.flashT - dt);
  // 粒子
  const P = juice._parts;
  if (P && P.visible) {
    const d = P.userData, arr = P.geometry.attributes.position.array;
    let alive = 0;
    for (let i = 0; i < d.N; i++) {
      if (d.life[i] <= 0) continue;
      d.life[i] -= dt; alive++;
      d.v[i * 3 + 1] -= 9.5 * dt;
      arr[i * 3] += d.v[i * 3] * dt;
      arr[i * 3 + 1] = Math.max(0.02, arr[i * 3 + 1] + d.v[i * 3 + 1] * dt);
      arr[i * 3 + 2] += d.v[i * 3 + 2] * dt;
      if (d.life[i] <= 0) arr[i * 3 + 1] = -999;
    }
    P.geometry.attributes.position.needsUpdate = true;
    if (alive === 0) P.visible = false;
  }
  // 闪白（无障碍开关生效）
  if (document.body) {
    const on = juice.flashT > 0 && !juice.reduceFlashing;
    if (document.body.classList.contains("fx-flash") !== on) document.body.classList.toggle("fx-flash", on);
  }
  // 挤压&拉伸：squash(1.3,0.7) -> 0.18s 内 ease-out 回 1
  if (heroActor) {
    if (juice.squashT > 0) {
      const t = 1 - juice.squashT / juice.squashDur;          // 0 -> 1
      const tri = 1 - Math.abs(2 * t - 1);                    // 0->1->0
      const e = 1 - Math.pow(1 - tri, 3);                     // ease-out
      heroActor.scale.set(1 + 0.30 * e, 1 - 0.30 * e, 1);
    } else if (juice._baseScale) {
      heroActor.scale.copy(juice._baseScale);
      juice._baseScale = null;
    }
  }
  return juice.trauma;
}

// 无障碍热键：M = 关/开 全部动效（震屏+闪白）
addEventListener("keydown", function (ev) {
  if (ev.key === "m" || ev.key === "M") {
    const off = !(juice.reduceShake && juice.reduceFlashing);
    juice.reduceShake = off; juice.reduceFlashing = off;
    if (off) juice.trauma = 0;
  }
});

function updateCamera(dt) {
  if (!W || camFrozen) return;
  const px = W.player.x / W2S, pz = W.player.y / W2S;

  // 死区 + 限速：玩家在中圈内相机绝对静止
  const dx = px - focus.x, dz = pz - focus.z;
  const d = Math.sqrt(dx * dx + dz * dz);
  if (d > CAM.deadR) {
    const step = Math.min(d - CAM.deadR, CAM.maxSpeed * dt);
    focus.x += dx / d * step;
    focus.z += dz / d * step;
  }
  // 焦点锁在场地内，避免机位飘到墙外
  const L = CAM.lim;
  focus.x = focus.x < -L ? -L : (focus.x > L ? L : focus.x);
  focus.z = focus.z < -L ? -L : (focus.z > L ? L : focus.z);

  const co = Math.cos(ISO_ELEV) * CAM.dist;
  camera.position.set(
    focus.x + Math.sin(ISO_AZIM) * co,
    Math.sin(ISO_ELEV) * CAM.dist,
    focus.z + Math.cos(ISO_AZIM) * co
  );
  camera.lookAt(focus.x, 0, focus.z);          // 注视点也锁在焦点上（不追玩家）-> 不摆

  // ===== 冲击反馈：临时偏移加在【基座之上】，偏差不跨帧累积 =====
  // 采样用三角函数而非逐帧 rand（game-feel 原话：逐帧随机 = 抖动噪声，不是力量感）
  if (juice.trauma > 0 && !juice.reduceShake) {
    const sh = juice.trauma * juice.trauma;    // trauma 平方衰减（1.2/s）
    const t = T * 30;
    // ⚠️ 2026-09-23 主人试玩反馈「震动太大」-> 下调幅度（尤其 roll：等距视角下相机滚转最晕）
    // 参考：1 世界单位 ≈ 38px（VIEW=12.2）。满 trauma 时位移 ~5px、roll ~1.7°（原为 ~8px / ~5.7°）
    camera.position.x += 0.12 * sh * Math.sin(t * 1.7);
    camera.position.y += 0.08 * sh * Math.sin(t * 2.3);
    camera.position.z += 0.12 * sh * Math.sin(t * 1.1);
    camera.rotation.z += 0.03 * sh * Math.sin(t * 1.3);
  }

  sun.position.set(focus.x + 11, 20, focus.z + 8);
  sun.target.position.set(focus.x, 0, focus.z);
  sun.target.updateMatrixWorld();
}
function updateRain(dt) {
  if (!rainPts) return;
  const a = rainPts.geometry.attributes.position, arr = a.array;
  for (let i = 0; i < rainVel.length; i++) {
    arr[i * 3 + 1] -= rainVel[i] * dt;
    if (arr[i * 3 + 1] < 0) {
      arr[i * 3 + 1] = 22 + Math.random() * 4;
      arr[i * 3] = (Math.random() - .5) * 46; arr[i * 3 + 2] = (Math.random() - .5) * 46;
    }
  }
  a.needsUpdate = true;
  rainPts.position.set(focus.x, 0, focus.z);   // 锚焦点，别锚玩家（否则雨幕跟着人游）
}
function updateLanterns(t) {
  for (let i = 0; i < LANT.length; i++) {
    const g = 2.2 + Math.sin(t * 2.1 + i * 2.0) * 0.45 + Math.sin(t * 7.3 + i) * 0.15;
    LANT[i].mat.emissiveIntensity = g;
    LANT[i].light.intensity = 2.4 + g * 0.25;
  }
}

// ===== 血石 / 敌方弹体 =====
const stonePool = [], projPool = [];
function syncProjectiles() {
  const st = W.castStones, pj = W.projectiles;
  while (stonePool.length < st.length) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.21, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xff4d6a }));
    scene.add(m); stonePool.push(m);
  }
  stonePool.forEach((m, i) => {
    const s = st[i];
    m.visible = !!s;
    if (s) m.position.set(s.x / W2S, 0.52 + Math.sin(T * 7 + i) * 0.07, s.y / W2S);
  });
  while (projPool.length < pj.length) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.18, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xffb04a }));
    scene.add(m); projPool.push(m);
  }
  projPool.forEach((m, i) => {
    const q = pj[i];
    m.visible = !!q;
    if (q) m.position.set(q.x / W2S, 0.6, q.y / W2S);
  });
}

// ===== 相机侧墙体淡出 =====
// 相机固定位于 +X/+Z 方向，所以只有这两面墙可能挡住玩家；玩家靠近时把它们变半透明。
function updateWallFade() {
  if (!W || !WALLS.length) return;
  const px = W.player.x / W2S, pz = W.player.y / W2S;
  for (let i = 0; i < WALLS.length; i++) {
    const w = WALLS[i];
    const dist = w.axis === "x" ? (WALL_R - w.side * px) : (WALL_R - w.side * pz);
    const fade = (w.side > 0) && dist < 4.6;      // 只在相机侧 + 靠近时淡
    const op = fade ? 0.26 : 1;
    for (let k = 0; k < w.parts.length; k++) {
      const mat = w.parts[k].material;
      if (mat.transparent !== fade) { mat.transparent = fade; mat.needsUpdate = true; }
      if (mat.opacity !== op) mat.opacity = op;
      mat.depthWrite = !fade;
    }
  }
}

// ===== BOSS 地面预警渲染 =====
function updateTelegraphs(t) {
  const boss = W ? W.enemies.find(e => e.boss && !e.dead) : null;
  const charging = boss && boss.state === "charging";
  const teleing = boss && boss.state === "windup_skill";
  if (tele.pivot) tele.pivot.visible = !!(boss && (charging || (teleing && boss.skill === "charge")));
  if (tele.circ) tele.circ.visible = !!(teleing && boss.skill === "slam");
  if (tele.ring) tele.ring.visible = tele.circ.visible;
  if (!boss) return;

  if (tele.pivot && tele.pivot.visible) {
    tele.pivot.position.set(boss.x / W2S, 0.04, boss.y / W2S);
    tele.pivot.rotation.y = Math.atan2(boss.cdx, boss.cdy);
    // 越接近落招，闪得越快（倒计时读法）
    const k = 1 - Math.max(0, boss.tele) / Math.max(0.001, boss.teleTotal);
    const pulse = 0.55 + 0.45 * Math.sin(t * (10 + 26 * k));
    tele.strip.material.opacity = 0.26 + 0.40 * k * pulse;
    tele.edge.material.opacity = 0.34 + 0.50 * k * pulse;
  }
  if (tele.circ && tele.circ.visible) {
    const r = Math.max(0.05, boss.slamR / W2S);
    tele.circ.position.set(boss.x / W2S, 0.045, boss.y / W2S);
    tele.ring.position.set(boss.x / W2S, 0.05, boss.y / W2S);
    tele.circ.scale.set(r, r, 1);
    tele.ring.scale.set(r, r, 1);
    const k = 1 - Math.max(0, boss.tele) / Math.max(0.001, boss.teleTotal);
    const pulse = 0.55 + 0.45 * Math.sin(t * (10 + 26 * k));
    tele.circ.material.opacity = 0.18 + 0.30 * k * pulse;
    tele.ring.material.opacity = 0.45 + 0.45 * k * pulse;
  }
  if (charging && tele.strip) { tele.strip.material.opacity = 0.55; tele.edge.material.opacity = 0.7; }
}

// ===== HUD =====
const hud = {};
function setStyle(el, prop, val) { if (el && el.style) el.style[prop] = val; }
function setText(el, txt) { if (el) el.textContent = txt; }

function bindHud() {
  ["hpFill", "hpGhost", "hpText", "stFill", "stText", "itFill", "itText",
   "stat", "skills", "ebarLayer", "center", "tech", "clock", "hpTicks", "hpTag", "popLayer"]
    .forEach(id => hud[id] = document.getElementById(id));

  let html = "";
  for (let i = 1; i < 10; i++) html += `<i style="left:${(i * 10).toFixed(0)}%"></i>`;   // 每 10 点一段
  if (hud.hpTicks) hud.hpTicks.innerHTML = html;

  const skills = [
    { key: "左键", name: "攻击", ready: p => p.atkPhase === null && p.novaPhase === null },
    { key: "右键", name: "血石", ready: p => p.castAmmo > 0, hot: p => p.castAmmo > 0 },
    { key: "Q", name: "重击", ready: p => p.novaPhase === null },
    { key: "空格", name: "闪避", ready: p => p.dashCd <= 0, hot: p => p.dashCd <= 0 },
    { key: "F", name: "神威", ready: p => p.gauge >= JH.N.player.gaugeMax, hot: p => p.gauge >= JH.N.player.gaugeMax }
  ];
  hud.skills.innerHTML = skills.map((s, i) =>
    `<div class="sk" id="sk${i}"><div class="skk">${s.key}</div><div class="skn">${s.name}</div></div>`).join("");
  hud.skillDefs = skills;
}

function projectToScreen(x, y, z) {
  const v = new THREE.Vector3(x, y, z);
  v.project(camera);
  return { x: (v.x * .5 + .5) * innerWidth, y: (-v.y * .5 + .5) * (innerHeight), vis: v.z < 1 };
}

let ebarPool = [], popPool = [];
function updateHud() {
  const p = W.player;
  const hpR = Math.max(0, p.hp / p.hpMax);
  setStyle(hud.hpFill, "width", (hpR * 100).toFixed(1) + "%");
  setStyle(hud.hpGhost, "width", (hpR * 100).toFixed(1) + "%");
  setText(hud.hpText, Math.ceil(Math.max(0, p.hp)) + " / " + p.hpMax);
  const gR = p.gauge / JH.N.player.gaugeMax;
  setStyle(hud.stFill, "width", (gR * 100).toFixed(1) + "%");
  if (hud.stFill) hud.stFill.className = gR >= 1 ? "full" : "";
  setText(hud.stText, p.callT > 0 ? "神威 · 释放中 " + p.callT.toFixed(1) + "s"
                                  : (gR >= 1 ? (isTouchMode() ? "神威 · 可释放" : "神威 · 满 F") : Math.floor(p.gauge) + " / 100"));
  setText(hud.hpTag, p.callT > 0 ? "无敌" : "");
  const ammo = p.castAmmo > 0 ? 1 : 0;
  setStyle(hud.itFill, "width", (ammo * 100).toFixed(1) + "%");
  if (hud.itFill) hud.itFill.className = ammo ? "ammo" : "";
  setText(hud.itText, ammo ? "血石 ●" : "血石 ○ 回收中");

  const live = W.enemies.filter(e => !e.dead).length;
  const boss = W.enemies.find(e => e.boss && !e.dead);
  if (hud.stat) {
    hud.stat.innerHTML = `第 <b>${room + 1}</b> 间${boss ? " · <span style='color:#ff7a5a'>BOSS</span>" : ""}<br>` +
      `余敌 <b>${live}</b><br><small>斩杀 ${W.kills}</small>`;
  }
  if (hud.skillDefs) hud.skillDefs.forEach((s, i) => {
    const el = document.getElementById("sk" + i);
    if (!el) return;
    el.className = "sk" + (s.ready(p) ? " on" : " off") + (s.hot && s.hot(p) ? " hot" : "");
  });
  if (isTouchMode()) {
    const cls = (id, c, on) => { const el = document.getElementById(id); if (el) el.classList.toggle(c, on); };
    cls("btnDash", "cool", p.dashCd > 0);
    cls("btnCast", "cool", p.castAmmo <= 0);
    cls("btnSpecial", "cool", p.novaPhase !== null);
    const callReady = p.gauge >= JH.N.player.gaugeMax;
    cls("btnCall", "ready", callReady);
    cls("btnCall", "cool", !callReady);
  }

  // 敌人血条
  const liveE = W.enemies.filter(e => !e.dead && e.hp < e.hpMax);
  while (ebarPool.length < liveE.length) {
    const d = document.createElement("div"); d.className = "ebar";
    d.innerHTML = "<i></i>"; hud.ebarLayer.appendChild(d); ebarPool.push(d);
  }
  ebarPool.forEach((d, i) => {
    const e = liveE[i];
    if (!e) { d.style.display = "none"; return; }
    const s = projectToScreen(e.x / W2S, e.boss ? 5.1 : (e.kind === "heavy" ? 2.9 : 2.55), e.y / W2S);
    d.style.display = s.vis ? "block" : "none";
    d.style.left = s.x + "px"; d.style.top = s.y + "px";
    if (e.boss) d.classList.add("boss"); else d.classList.remove("boss");
    d.firstChild.style.width = Math.max(0, e.hp / e.hpMax * 100) + "%";
  });

  // 伤害飘字
  const livePops = W.pops;
  while (popPool.length < livePops.length) {
    const d = document.createElement("div"); d.className = "pop";
    hud.popLayer.appendChild(d); popPool.push(d);
  }
  popPool.forEach((d, i) => {
    const o = livePops[i];
    if (!o) { d.style.display = "none"; return; }
    const s = projectToScreen(o.x / W2S, 2.2, o.y / W2S);
    d.style.display = "block";
    d.style.left = s.x + "px"; d.style.top = (s.y - o.t * 26) + "px";
    d.style.opacity = String(Math.max(0, 1 - o.t / o.life));
    d.textContent = o.text;
    d.className = "pop " + o.kind;
  });

  if (dead) hud.center.className = "show";
  else if (cleared) hud.center.className = "show";
}

// ===== 主循环 =====
function resize() {
  if (!renderer || !camera) return;
  const w = innerWidth, h = innerHeight;
  VIEW = viewHalf();
  const handheld = coarsePointer() || w <= 600;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, handheld ? 1.5 : 2));
  renderer.setSize(w, h);
  camera.left = -VIEW * (w / h); camera.right = VIEW * (w / h);
  camera.top = VIEW; camera.bottom = -VIEW;
  camera.updateProjectionMatrix();
}
addEventListener("resize", resize);
addEventListener("orientationchange", () => setTimeout(resize, 120));
if (window.visualViewport) window.visualViewport.addEventListener("resize", resize);
document.getElementById("center").addEventListener("pointerdown", e => {
  if (!W) return;
  if (dead) { e.preventDefault(); reset(true); }
  else if (cleared) { e.preventDefault(); nextRoom(); }
});

let acc = 0, T = 0;
let camFrozen = false;      // closeup() 诊断用：冻结相机跟随
let simHold = false;        // 诊断用：暂停战斗推进（否则预警在截图前就播完了）
function loop() {
  requestAnimationFrame(loop);
  const dt = Math.min(.1, clock.getDelta());
  T += dt;
  if (W) {
    acc += dt;
    let g = 0;
    while (acc >= W.dt && g++ < 8) { if (!simHold) JH.tick(W, buildInput()); acc -= W.dt; }
    btn.lEdge = false; btn.rEdge = false; edge = {};

    // Hades 没有「受击后无敌帧」：防御完全靠闪避的无敌帧
    prevHp = W.player.hp;
    dead = W.player.dead;
    if (dead) {
      if (!hud.center.dataset.set) {
        hud.center.dataset.set = "1";
        hud.center.innerHTML = "<h2>倒下</h2><p>" + (isTouchMode() ? "轻触屏幕重新开始" : "按 R 重新开始") + "</p>";
      }
    } else {
      hud.center.dataset.set = "";
      const liveN = W.enemies.filter(e => !e.dead).length;
      if (liveN === 0 && !cleared) {
        cleared = true;
        hud.center.className = "show";
        hud.center.innerHTML = "<h2>肃 清</h2><p>" + (isTouchMode() ? "轻触屏幕进入第 " : "按 R 进入第 ") + (room + 2) + " 间</p>";
      }
    }
    syncActors(dt);
    syncProjectiles();
    juiceScan();
    syncJuice(dt);
  }
  updateCamera(dt);
  updateRain(dt);
  updateLanterns(T);
  if (W) updateTelegraphs(T);
  updateWallFade();
  if (renderer && scene && camera) renderer.render(scene, camera);
  if (W) updateHud();
}

// ===== 自检 API（给 headless 截图脚本用）=====
window.__p = {
  snap() {
    if (!W) return { booted: false };
    const boss = W.enemies.find(e => e.boss && !e.dead);
    return {
      booted: true, three: typeof THREE !== "undefined", threeRev: THREE.REVISION,
      gltf: modelsReady, actors: actors.size,
      ctx: !!(renderer && renderer.getContext && renderer.getContext()),
      room: room + 1, hp: W.player.hp, hpMax: W.player.hpMax,
      gauge: +W.player.gauge.toFixed(1), ammo: W.player.castAmmo,
      atkStep: W.player.atkStep, atkPhase: W.player.atkPhase,
      callT: +W.player.callT.toFixed(2), stones: W.castStones.length, projs: W.projectiles.length,
      enemies: W.enemies.filter(e => !e.dead).length, kills: W.kills,
      boss: boss ? { hp: boss.hp, state: boss.state, skill: boss.skill, tele: +(boss.tele || 0).toFixed(2) } : null,
      dead, cleared, shadows: !!(renderer && renderer.shadowMap.enabled),
      bound: BOUND, wallInnerW: +WALL_INNER.toFixed(2),
      hpBarWidth: hud.hpFill ? hud.hpFill.style.width : null,
      touch: isTouchMode(), dpr: renderer ? renderer.getPixelRatio() : null, view: +VIEW.toFixed(2)
    };
  },
  // 空气墙对称性实测：分别把玩家往 +X 和 +Y 顶到底，两值应当相等且 = BOUND-20
  wallTest() {
    const p = W.player;
    const keep = { x: p.x, y: p.y, vx: p.vx, vy: p.vy, hp: p.hp, dead: p.dead };
    const run = (mx, my) => {
      p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; p.dead = false; p.hp = p.hpMax; p.postureBroken = 0;
      for (let i = 0; i < 420; i++) JH.tick(W, { mx, my });
      return { x: p.x, y: p.y };
    };
    const a = run(1, 0), b = run(0, 1);
    Object.assign(p, keep);
    return {
      xMax: +a.x.toFixed(1), yMax: +b.y.toFixed(1),
      expected: BOUND - 20,
      xW: +(a.x / W2S).toFixed(2), yW: +(b.y / W2S).toFixed(2),
      wallInnerWorld: +WALL_INNER.toFixed(2),
      // 注意比的是「各自被推的那个轴能走多远」：a.x（推 X 的结果）对 b.y（推 Y 的结果）。
      // 早先写成 a.x 比 b.x，第二次只推 Y 所以 b.x 必为 0 -> 永远报不对称（校验法本身错了）。
      symmetric: Math.abs(a.x - b.y) < 0.5,
      flushWithWall: Math.abs(a.x / W2S - (WALL_INNER - 0.35)) < 0.02
    };
  },
  // 诊断：把相机推到某个角色身上并收窄视野，用来肉眼验模型朝向/比例/剪影
  closeup(kind, dist, view) {
    const p = W.player;
    let tx = p.x / W2S, tz = p.y / W2S;
    if (kind === "mob") { const e = W.enemies.find(e => !e.dead && !e.boss); if (e) { tx = e.x / W2S; tz = e.y / W2S; } }
    if (kind === "boss") { const e = W.enemies.find(e => e.boss); if (e) { tx = e.x / W2S; tz = e.y / W2S; } }
    const d = dist || 14;
    camera.position.set(
      tx + Math.sin(ISO_AZIM) * Math.cos(ISO_ELEV) * d,
      Math.sin(ISO_ELEV) * d,
      tz + Math.cos(ISO_AZIM) * Math.cos(ISO_ELEV) * d);
    camera.lookAt(tx, 1.35, tz);
    const v = view || 3.4;
    const w = innerWidth, h = innerHeight;
    camera.top = v; camera.bottom = -v;
    camera.left = -v * (w / h); camera.right = v * (w / h);
    camera.updateProjectionMatrix();
    camFrozen = true;
    return true;
  },
  hold(v) { simHold = !!v; return true; },
  unfreeze() { camFrozen = false; resize(); return true; },
  // 把玩家顶到墙上并留在那里，用于拍「空气墙 = 视觉墙」的证据图（不只是数字）
  pressWall(dir, ticks) {
    const p = W.player;
    const mx = dir === "y" ? 0 : 1, my = dir === "y" ? 1 : 0;
    for (let i = 0; i < (ticks || 430); i++) JH.tick(W, { mx, my });
    return { x: +p.x.toFixed(1), y: +p.y.toFixed(1), xW: +(p.x / W2S).toFixed(2), yW: +(p.y / W2S).toFixed(2) };
  },
  // 朝向实测：鼠标放到指定屏幕点，跑 40 帧让 face 收敛，然后对比
  //   「模型正面在世界里的实际方向」 vs 「玩家->鼠标连线方向」
  // 这样能一次判定模型是否 180° 装反，而不是靠看图猜。
  aimProbe(sx, sy) {
    const save = { x: mouse.x, y: mouse.y };
    mouse.x = sx; mouse.y = sy;
    const p = W.player;
    p.face = 0;
    for (let i = 0; i < 40; i++) JH.tick(W, buildInput());
    const a = aimToWorld();
    const want = Math.atan2(a.y - p.y, a.x - p.x);
    heroActor.rotation.y = YAW_FIX - p.face;   // 探针直调 tick，不会走渲染循环 -> 得自己同步
    const mz = new THREE.Vector3(0, 0, -1).applyQuaternion(heroActor.quaternion);
    const pz2 = new THREE.Vector3(0, 0, 1).applyQuaternion(heroActor.quaternion);
    const fwd = new THREE.Vector3(); camera.getWorldDirection(fwd);
    const out = {
      screen: [sx, sy],
      playerW: [+(p.x / W2S).toFixed(2), +(p.y / W2S).toFixed(2)],
      aimW: [+(a.x / W2S).toFixed(2), +(a.y / W2S).toFixed(2)],
      faceDeg: +(p.face * 180 / Math.PI).toFixed(1),
      wantDeg: +(want * 180 / Math.PI).toFixed(1),
      expectFwd: [+Math.cos(p.face).toFixed(2), +Math.sin(p.face).toFixed(2)],
      modelMinusZ: [+mz.x.toFixed(2), +mz.z.toFixed(2)],
      modelPlusZ: [+pz2.x.toFixed(2), +pz2.z.toFixed(2)],
      cameraPos: camera.position.toArray().map(v => +v.toFixed(2))
    };
    mouse.x = save.x; mouse.y = save.y;
    return out;
  },
  // 朝向取证：face=45deg 时玩家正好"面朝相机"（相机方位角就是 45 度）。
  // 若看到后背 -> 模型视觉正面不是 -Z；若看到面甲 -> 是 -Z。
  // 传第二个参数可临时覆写 YAW_FIX，用于同一页面内对比两种约定。
  faceTest(deg, yawFixDeg) {
    const f = (deg === undefined ? 45 : deg) * Math.PI / 180;
    const yf = (yawFixDeg === undefined || yawFixDeg === null) ? null : yawFixDeg * Math.PI / 180;
    W.player.face = f; W.player.vx = 0; W.player.vy = 0;
    heroActor.rotation.y = (yf === null ? YAW_FIX : yf) - f;
    for (const e of W.enemies) e.dead = true;      // 清场，画面干净
    const mz = new THREE.Vector3(0, 0, -1).applyQuaternion(heroActor.quaternion);
    const zv = new THREE.Vector3(0, 0, 1).applyQuaternion(heroActor.quaternion);
    return {
      faceDeg: deg,
      yawFixUsedDeg: +(((yf === null ? YAW_FIX : yf) * 180 / Math.PI)).toFixed(1),
      cameraIsAt: [+(camera.position.x - W.player.x / W2S).toFixed(2), +(camera.position.z - W.player.y / W2S).toFixed(2)],
      modelMinusZ: [+mz.x.toFixed(2), +mz.z.toFixed(2)],
      modelPlusZ: [+zv.x.toFixed(2), +zv.z.toFixed(2)]
    };
  },
  // 相机稳定性取证：走长直线，采样相机高度与焦点步长。
  // 「上下挑动」的根因就是相机 y 在动 —— 这里直接量它是否恒定。
  camWalkProbe(ticks) {
    const n = ticks || 240;
    camFrozen = false;
    W.enemies.forEach(e => { e.dead = true; });     // 清场，专心测相机
    camSnapToPlayer();
    const ys = [], samples = [];
    let prevF = { x: focus.x, z: focus.z }, maxStep = 0;
    for (let i = 0; i < n; i++) {
      JH.tick(W, { mx: 1, my: 1 });                 // 一直往斜对角走
      updateCamera(1 / 60);
      ys.push(camera.position.y);
      const step = Math.sqrt((focus.x - prevF.x) ** 2 + (focus.z - prevF.z) ** 2);
      if (step > maxStep) maxStep = step;
      prevF = { x: focus.x, z: focus.z };
      if (i % 60 === 0) samples.push({
        tick: i, playerW: [+(W.player.x / W2S).toFixed(2), +(W.player.y / W2S).toFixed(2)],
        focus: [+focus.x.toFixed(2), +focus.z.toFixed(2)], camY: +camera.position.y.toFixed(4)
      });
    }
    const lo = Math.min.apply(null, ys), hi = Math.max.apply(null, ys);
    const lim = CAM.maxSpeed / 60;
    return {
      camYmin: +lo.toFixed(4), camYmax: +hi.toFixed(4),
      camYconstant: (hi - lo) < 1e-6,
      maxFocusStep: +maxStep.toFixed(4), stepLimit: +lim.toFixed(4),
      stepLimitRespected: maxStep <= lim + 1e-6,
      playerEndW: [+(W.player.x / W2S).toFixed(2), +(W.player.y / W2S).toFixed(2)],
      focusEnd: [+focus.x.toFixed(2), +focus.z.toFixed(2)],
      lagFromDeadzone: +Math.hypot(W.player.x / W2S - focus.x, W.player.y / W2S - focus.z).toFixed(2),
      samples
    };
  },
  camInfo() {
    return { focus: [+focus.x.toFixed(2), +focus.z.toFixed(2)], cam: camera.position.toArray().map(v => +v.toFixed(2)) };
  },
  // 输入空间验证：按键 -> buildInput 给内核的世界向量。
  // W 必须 = 世界(-x,-z)（= 屏幕上/远离相机），D 必须 = 世界(+x,-z)（= 屏幕右）。
  inputProbe(k) {
    keys["w"] = !!k.w; keys["a"] = !!k.a; keys["s"] = !!k.s; keys["d"] = !!k.d;
    const inp = buildInput();
    keys["w"] = keys["a"] = keys["s"] = keys["d"] = false;
    return { pressed: k, mx: +inp.mx.toFixed(3), my: +inp.my.toFixed(3) };
  },
  // Hades 套件机械验证：逐条量出来，不靠"看着像"
  kitTest() {
    const p = W.player;
    const out = {};
    const reset = () => {
      W.enemies.forEach(x => { x.dead = true; });
      W.castStones.length = 0; W.projectiles.length = 0;
      p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; p.face = 0; p.hp = p.hpMax; p.dead = false;
      p.atkPhase = null; p.atkStep = 0; p.atkBuf = false; p.comboT = 0; p.atkHitDone = false;
      p.dashT = 0; p.dashCd = 0; p.dashIF = 0; p.invulnT = 0; p.dashAbilityUsed = false;
      p.novaPhase = null; p.gauge = 0; p.callT = 0; p.stun = 0;
      p.castAmmo = JH.N.player.castAmmo; p.castCd = 0;
      W.cleared = false;
    };
    const AIM = { x: 100000, y: 0 };     // 鼠标放在正右 -> face 收敛到 0

    // ① 三连击伤害序列（用霸体重甲当靶，免得被击退出射程）
    reset();
    const t1 = JH.spawnEnemy(W, 44, 0, "heavy");
    const dmgs = []; let last = t1.hp;
    for (let i = 0; i < 200; i++) {
      const press = (p.atkPhase === null || p.atkPhase === "recover");
      JH.tick(W, { attack: press, aim: AIM });
      if (t1.hp < last) { dmgs.push(Math.round(last - t1.hp)); last = t1.hp; }
    }
    out.comboDamage = dmgs.slice(0, 6);

    // ② 闪避无敌帧 & 闪避中出手是否取消无敌
    reset();
    JH.tick(W, { dash: true, mx: 1, my: 0 });
    const ifDash = +p.invulnT.toFixed(3);
    JH.tick(W, { attack: true, aim: AIM });
    const ifAfterAbility = +p.invulnT.toFixed(3);
    out.dashIFrames = { rightAfterDash: ifDash, afterAttackDuringDash: ifAfterAbility,
                        cancelled: ifAfterAbility < 0.01 };

    // ③ 背刺：正面 vs 背后
    reset();
    const t3 = JH.spawnEnemy(W, 44, 0, "heavy");
    t3.face = Math.PI;                    // 敌人面朝玩家（正面砍）
    for (let i = 0; i < 200; i++) JH.tick(W, { aim: AIM });   // 让它站稳
    const beforeFront = t3.hp;
    for (let i = 0; i < 60; i++) JH.tick(W, { attack: i === 0, aim: AIM });
    const frontDmg = Math.round(beforeFront - t3.hp);
    t3.hp = t3.hpMax; t3.face = 0; t3.dead = false;           // 敌人背对玩家
    const beforeBack = t3.hp;
    for (let i = 0; i < 60; i++) JH.tick(W, { attack: i === 0, aim: AIM });
    const backDmg = Math.round(beforeBack - t3.hp);
    out.backstab = { front: frontDmg, back: backDmg, ratio: +(backDmg / Math.max(1, frontDmg)).toFixed(2) };

    // ④ 血石：发出 -> 命中 -> 弹药归零 -> 拾回
    reset();
    const t4 = JH.spawnEnemy(W, 120, 0, "heavy");
    JH.tick(W, { cast: true, aim: AIM });
    const ammoAfterCast = p.castAmmo, stonesSpawned = W.castStones.length;
    for (let i = 0; i < 30; i++) JH.tick(W, { aim: AIM });
    const stoneHit = t4.hp < t4.hpMax;
    let picked = false;
    for (let i = 0; i < 260; i++) { JH.tick(W, { aim: AIM }); if (p.castAmmo > 0) { picked = true; break; } }
    out.cast = { ammoAfterCast, stonesSpawned, stoneHit, returned: picked };

    // ⑤ Q 重击 AoE
    reset();
    const t5a = JH.spawnEnemy(W, 40, 0, "heavy");
    const t5b = JH.spawnEnemy(W, -40, 0, "heavy");
    for (let i = 0; i < 90; i++) JH.tick(W, { special: i === 0, aim: AIM });
    out.nova = { front: Math.round(t5a.hpMax - t5a.hp), behind: Math.round(t5b.hpMax - t5b.hp) };

    // ⑥ 神威：满槽 -> F -> 无敌 + 持续伤害
    reset();
    const t6 = JH.spawnEnemy(W, 60, 0, "heavy");
    p.gauge = JH.N.player.gaugeMax;
    JH.tick(W, { call: true, aim: AIM });
    out.call = { callT: +p.callT.toFixed(2), invuln: p.invulnT > 0, gaugeAfter: Math.round(p.gauge) };
    const hpBefore = t6.hp;
    for (let i = 0; i < 60; i++) JH.tick(W, { aim: AIM });
    out.call.dps1s = Math.round(hpBefore - t6.hp);

    // ⑦ 无体力/无格挡字段（确认旧套件已移除）
    out.legacyFieldsGone = (p.stamina === undefined && p.intent === undefined && p.echo === undefined);

    reset();
    return out;
  },
  // ① 瞄准解耦验证：鼠标固定不动，角色后撤 —— 朝向必须【几乎零漂移】
  //    同时算出"旧的点式瞄准"在同一次位移下会漂多少，作为对照。
  aimDecouple() {
    W.enemies.forEach(x => { x.dead = true; });
    const p = W.player;
    const saveM = { x: mouse.x, y: mouse.y };
    const saveK = { w: keys["w"], a: keys["a"], s: keys["s"], d: keys["d"] };
    mouse.x = innerWidth * 0.78; mouse.y = (innerHeight) / 2;   // 光标固定在正右
    ["w", "a", "s", "d"].forEach(k => keys[k] = false);
    p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; p.face = 0; p.dead = false;
    p.atkPhase = null; p.novaPhase = null; p.dashT = 0; p.lungeT = 0;

    for (let i = 0; i < 45; i++) JH.tick(W, buildInput());          // 让朝向收敛到鼠标
    const face0 = p.face;

    const pt0 = aimToWorld();
    const oldDir0 = pt0 ? Math.atan2(pt0.y - p.y, pt0.x - p.x) : null;   // 旧式：点式瞄准的方向

    keys["s"] = true;                                              // 按住 S 后撤 1 秒
    for (let i = 0; i < 60; i++) JH.tick(W, buildInput());
    keys["s"] = false;

    const pt1 = aimToWorld();
    const oldDir1 = pt1 ? Math.atan2(pt1.y - p.y, pt1.x - p.x) : null;

    const res = {
      movedW: [+(p.x / W2S).toFixed(2), +(p.y / W2S).toFixed(2)],    // 应为"朝相机方向"=屏幕上往下
      faceBefore: +face0.toFixed(4), faceAfter: +p.face.toFixed(4),
      newDriftDeg: +(Math.abs(p.face - face0) * 180 / Math.PI).toFixed(2),
      oldAimDriftDeg: (oldDir0 !== null && oldDir1 !== null)
        ? +(Math.abs(oldDir1 - oldDir0) * 180 / Math.PI).toFixed(2) : null,
      diag: camDiag()
    };
    mouse.x = saveM.x; mouse.y = saveM.y;
    ["w", "a", "s", "d"].forEach(k => keys[k] = false);
    return res;
  },
  // 相机/射线诊断（aimToWorld 返回 null 时用来说明原因）
  camDiag() { return camDiag(); },
  // ② 攻击前冲验证：分别单独触发三段，量各自的位移距离
  lungeProbe() {
    W.enemies.forEach(x => { x.dead = true; });
    const p = W.player;
    const AIM = { x: 100000, y: 0 };
    const out = [];
    for (let step = 0; step < 3; step++) {
      p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; p.face = 0; p.dead = false;
      p.lungeT = 0; p.comboT = 0; p.atkBuf = false; p.atkHitDone = false;
      p.novaPhase = null; p.dashT = 0;
      p.atkPhase = "windup"; p.atkStep = step;
      p.atkT = JH.N.player.combo[step].windup;
      for (let i = 0; i < 48; i++) JH.tick(W, { aim: AIM });
      out.push({ step: step + 1, distCombat: +Math.hypot(p.x, p.y).toFixed(1),
                 distWorld: +(Math.hypot(p.x, p.y) / W2S).toFixed(2),
                 faceDriftDeg: +(Math.abs(p.face) * 180 / Math.PI).toFixed(2) });
    }
    return out;
  },
  // ③ 死亡表现验证：死亡 clip 有没有播 + 之后是否淡出下沉缩小
  deathProbe() {
    W.enemies.forEach(x => { x.dead = true; });
    const e = JH.spawnEnemy(W, 90, 0, "light");
    syncActors(1 / 60);                       // 先建出 actor（死人不会再建）
    const hadActor = !!actors.get(e);
    e.hp = 0; e.dead = true;
    const firstOp = (a) => { let o = null; a.root && a.root.traverse(m => { if (o === null && m.isMesh && m.material) o = m.material.opacity; }); return o; };
    const samples = [];
    for (let i = 0; i < 200; i++) {
      syncActors(1 / 60);
      if (i % 25 === 0) {
        const a = actors.get(e);
        samples.push({
          frame: i,
          clip: a && a.userData.curKey ? String(a.userData.curKey).split("#")[0] : null,
          opacity: a && a.userData.root ? +firstOp(a.userData).toFixed(2) : null,
          y: a ? +a.position.y.toFixed(2) : null,
          scale: a ? +a.scale.x.toFixed(2) : null,
          visible: a ? a.visible : null
        });
      }
    }
    return { hadActor, frames: 200, samples };
  },
  // ① 攻击吸附 A/B 对照：目标放在面朝方向偏 100°（超过 86° 挥砍半角）
  //    关掉吸附必须【打不到】，打开必须【打到】，并量出距离是否被拉近。
  magnetProbe() {
    const p = W.player;
    const run = (magnetOn) => {
      W.enemies.forEach(x => { x.dead = true; });
      W.castStones.length = 0; W.projectiles.length = 0;
      JH.N.player.magnetOn = magnetOn;
      const e = JH.spawnEnemy(W, 0, 0, "light");
      e.hp = e.hpMax = 9999;
      const a = 100 * Math.PI / 180, R = 70;
      e.x = Math.cos(a) * R; e.y = Math.sin(a) * R;
      e.vx = 0; e.vy = 0; e.kbT = 0; e.walkStun = 0; e.dead = false;
      p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; p.face = 0; p.dead = false;
      p.atkPhase = null; p.atkStep = 0; p.lungeT = 0; p.atkBuf = false;
      p.atkHitDone = false; p.magnetTarget = null; p.hitPause = 0;
      const d0 = Math.hypot(e.x - p.x, e.y - p.y);
      const hp0 = e.hp;
      // 固定朝 +X 攻击（鼠标在正右）；目标在偏离 100° 的位置
      for (let i = 0; i < 70; i++) JH.tick(W, { attack: i === 0, aim: { x: 1000000, y: 0 } });
      return {
        hit: e.hp < hp0, dmg: Math.round(hp0 - e.hp),
        distBefore: +d0.toFixed(1),
        distAfter: +Math.hypot(e.x - p.x, e.y - p.y).toFixed(1)
      };
    };
    const off = run(false);
    const on = run(true);
    JH.N.player.magnetOn = true;
    W.enemies.forEach(x => { x.dead = true; });
    return { magnetOff: off, magnetOn: on };
  },
  // ② 击退验证：分别用三段各打一次，量敌人被推开的峰值距离
  knockProbe() {
    const p = W.player;
    const prev = JH.N.player.magnetOn;
    JH.N.player.magnetOn = false;                 // 排除吸附影响，只看击退
    const out = [];
    for (let step = 0; step < 3; step++) {
      W.enemies.forEach(x => { x.dead = true; });
      const e = JH.spawnEnemy(W, 0, 0, "light");
      e.hp = e.hpMax = 9999;
      e.x = 70; e.y = 0; e.vx = 0; e.vy = 0; e.kbT = 0; e.walkStun = 0; e.dead = false;
      p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; p.face = 0; p.dead = false;
      p.atkPhase = "windup"; p.atkStep = step;
      p.atkT = JH.N.player.combo[step].windup; p.atkHitDone = false;
      p.lungeT = 0; p.magnetTarget = null;
      const x0 = e.x;
      let peak = e.x, peakKbT = 0;
      for (let i = 0; i < 90; i++) {
        JH.tick(W, { aim: { x: 1000000, y: 0 } });
        if (e.x > peak) peak = e.x;
        if (e.kbT > peakKbT) peakKbT = e.kbT;
      }
      out.push({
        step: step + 1,
        pushedCombat: +(peak - x0).toFixed(1),
        pushedWorld: +((peak - x0) / W2S).toFixed(2),
        kbWindow: +peakKbT.toFixed(2),
        awayFromPlayer: peak > x0
      });
    }
    // 霸体重甲对照（armor 应该只吃 40% 击退）
    W.enemies.forEach(x => { x.dead = true; });
    const hv = JH.spawnEnemy(W, 0, 0, "heavy");
    hv.hp = hv.hpMax = 9999;
    hv.x = 70; hv.y = 0; hv.vx = 0; hv.vy = 0; hv.kbT = 0; hv.dead = false;
    p.x = 0; p.y = 0; p.vx = 0; p.vy = 0; p.face = 0; p.dead = false;
    p.atkPhase = "windup"; p.atkStep = 2;
    p.atkT = JH.N.player.combo[2].windup; p.atkHitDone = false; p.lungeT = 0;
    const hx0 = hv.x; let hpeak = hv.x;
    for (let i = 0; i < 90; i++) { JH.tick(W, { aim: { x: 1000000, y: 0 } }); if (hv.x > hpeak) hpeak = hv.x; }
    out.push({ step: "heavy(霸体)", pushedCombat: +(hpeak - hx0).toFixed(1), pushedWorld: +((hpeak - hx0) / W2S).toFixed(2), awayFromPlayer: hpeak > hx0 });
    JH.N.player.magnetOn = prev;
    W.enemies.forEach(x => { x.dead = true; });
    return out;
  },
  setMagnet(v) { JH.N.player.magnetOn = !!v; return JH.N.player.magnetOn; },
  next() { nextRoom(); return true; },
  boss() { return spawnBossNow(); },
  hurt(n) { JH.damagePlayer(W, n || 5, 0, 0); return true; },
  giveGauge(v) { W.player.gauge = Math.min(JH.N.player.gaugeMax, v === undefined ? 100 : v); return true; },
  clearNow() { W.enemies.forEach(e => { e.hp = 0; e.dead = true; }); return true; },
  // 让截图拍到"BOSS 正在放招 + 预警亮起"的一帧
  bossTelegraph(which) {
    const e = W.enemies.find(x => x.boss) || (spawnBossNow(), W.enemies[W.enemies.length - 1]);
    const p = W.player;
    e.dead = false; e.hp = Math.max(1, Math.round(e.hpMax * 0.62));
    if (which === "slam") {
      e.skill = "slam"; e.teleTotal = 1.15; e.tele = 0.42; e.slamR = e.slamRMax * 0.63;
    } else {
      e.skill = "charge"; e.teleTotal = 1.05; e.tele = 0.30;
      const a = Math.atan2(p.y - e.y, p.x - e.x);
      e.cdx = Math.cos(a); e.cdy = Math.sin(a);
    }
    e.state = "windup_skill";
    e.x = p.x - 40; e.y = p.y - 300;
    p.hp = Math.max(1, Math.round(p.hpMax * 0.7)); p.stamina = 6.2; p.intent = 0.8;
    p.echo = { x: p.x - 90, y: p.y + 46 }; p.echoT = 3.4;
    for (const x of W.enemies) if (x !== e && !x.dead && x.hp > 2) x.hp = 2;
    return { state: e.state, skill: e.skill, tele: e.tele, cd: [e.cdx, e.cdy] };
  },
  demo() {
    const p = W.player;
    p.dead = false; p.hp = Math.max(1, Math.round(p.hpMax * 0.55));
    p.stamina = 6.4; p.intent = 0.72;
    p.echo = { x: p.x - 90, y: p.y + 46 }; p.echoT = 3.4;
    for (let i = 0; i < W.enemies.length; i++) {
      const e = W.enemies[i];
      if (e.dead) continue;
      if (i === 0 && !e.boss) { e.x = p.x + 44; e.y = p.y - 8; e.state = "windup"; e.windup = .12; e.glint = true; }
      else e.hp = Math.max(1, Math.round(e.hpMax * (0.25 + 0.5 * Math.random())));
    }
    for (let k = 0; k < 60; k++) JH.tick(W, {});
    return true;
  }
};

// ===== 自动化验证契约（对齐 openai/skills develop-web-game，该 skill 为 Apache-2.0）=====
// ① window.advanceTime(ms)：确定性步进 —— 不依赖 rAF；官方原话：没有它自动化测试会 flaky
window.advanceTime = function (ms) {
  if (!W) return 0;
  const step = W.dt || (1 / 60);
  const n = Math.max(1, Math.round((ms || 16.7) / 1000 / step));
  for (let i = 0; i < n; i++) {
    T += step;
    if (!simHold) JH.tick(W, buildInput());
    btn.lEdge = false; btn.rEdge = false; edge = {};
    syncActors(step);
    syncProjectiles();
    juiceScan();
    syncJuice(step);
  }
  prevHp = W.player.hp;
  dead = W.player.dead;
  updateCamera(step * n);
  updateRain(step * n);
  updateLanterns(T);
  updateTelegraphs(T);
  updateWallFade();
  if (renderer && scene && camera) renderer.render(scene, camera);
  updateHud();
  return n;
};

// ② window.render_game_to_text()：返回状态 JSON【字符串】—— 足以「不看画面也能判断该做什么」
// 官方要求：声明坐标系 + 只放当前可见/可交互实体，不放长历史
window.render_game_to_text = function () {
  if (!W) return JSON.stringify({ booted: false });
  const boss = W.enemies.find(e => e.boss && !e.dead);
  return JSON.stringify({
    coordNote: "世界原点=场地中心；x 向右、y 向下（与屏幕近似同向）；世界单位*W2S=战斗单位(W2S=" + W2S + ")",
    mode: dead ? "dead" : (cleared ? "cleared" : "fighting"),
    player: {
      x: +(W.player.x / W2S).toFixed(2), y: +(W.player.y / W2S).toFixed(2),
      hp: W.player.hp, hpMax: W.player.hpMax,
      atkStep: W.player.atkStep, atkPhase: W.player.atkPhase,
      invulnerable: W.player.dashT > 0
    },
    enemies: W.enemies.filter(e => !e.dead).map(e => ({
      x: +(e.x / W2S).toFixed(2), y: +(e.y / W2S).toFixed(2), hp: e.hp, boss: !!e.boss
    })),
    pickups: W.castStones.map(s => ({ x: +(s.x / W2S).toFixed(2), y: +(s.y / W2S).toFixed(2) })),
    score: { kills: W.kills, room: room + 1, cleared: cleared },
    juice: { trauma: +juice.trauma.toFixed(3), reduceMotion: !!(juice.reduceShake && juice.reduceFlashing) },
    touch: { mode: isTouchMode(), joystick: [+touchState.joyX.toFixed(2), +touchState.joyY.toFixed(2)], attackHeld: touchState.attack }
  });
};

// ===== 启动 =====
async function boot() {
  initThree();
  buildScene();
  buildTelegraphs();
  buildRain();
  bindHud();
  setupTouchControls();
  try {
    await loadModels();
    console.log("[iso3d] GLTF ready:", Object.keys(GLB).join(","));
  } catch (err) {
    console.warn("[iso3d] GLTF failed, falling back to markers:", err && err.message);
  }
  reset(true);
  resize();
  const ld = document.getElementById("load");
  if (ld) ld.style.display = "none";
  requestAnimationFrame(loop);
  console.log("[iso3d] three r" + THREE.REVISION + " ready · bound=" + BOUND + " wallInner=" + WALL_INNER.toFixed(2));
}
boot();
