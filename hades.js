/* hades.js — Hades 式战斗内核（Zagreus + Stygius 基础姿态）
 *
 * 数值与机制来源：Hades 官方 wiki（Stygian Blade / Gameplay mechanics）、
 * fextralife Combat 页、以及 r/HadesTheGame 的战斗系统拆解。
 * 只复刻"机制与手感"，不搬任何代码（Hades 是商业作，无源码可搬）。
 *
 * ── 键位（与 Hades PC 默认一致）──
 *   WASD 移动（【屏幕相对】：W = 朝屏幕上方走）
 *   鼠标 瞄准（角色朝向鼠标连线）
 *   左键 = Attack   三连击：20 / 20 / 突刺 30 + 击退（每段前摇递增）
 *   右键 = Cast     血石：50 伤害，发射 → 钉住 → 拾回 / 自动回
 *   Q    = Special  Nova Smash：50 伤害，自身周围 AoE
 *   空格 = Dash     期间【完全无敌】，最高优先级、可取消收招
 *   F    = Call     神威槽满释放：期间无敌 + 持续伤害
 *
 * ── 与"只狼式"内核的关键差别（这就是"怪"的来源）──
 *   ✗ 无体力条、✗ 无格挡、✗ 无架势/破势
 *   ✓ 受伤【不打断】玩家动作（只有行走/待机会短暂硬直）
 *   ✓ 闪避无敌帧；但闪避中一旦攻击/施法，剩余无敌立即失效
 *   ✓ 背刺加成；AoE 技能不吃背刺
 */
"use strict";

var JH = (function () {

  // ===== 数值（Hades 基础姿态；血量为可玩性做了放大）=====
  var N = {
    player: {
      moveSpeed: 260, accel: 2200, decel: 2600,
      hp: 100, hpMax: 100,

      // 三连击（wiki: each subsequent strike has increased windup time）
      // lunge/lungeDur：每段攻击都朝面向冲一段（第三下突刺冲得最远）
      combo: [
        { windup: 0.05, active: 0.060, recover: 0.12, dmg: 20, kb: 260, name: "斩", lunge: 620, lungeDur: 0.15 },
        { windup: 0.07, active: 0.060, recover: 0.14, dmg: 20, kb: 300, name: "斩", lunge: 680, lungeDur: 0.15 },
        { windup: 0.11, active: 0.080, recover: 0.28, dmg: 30, kb: 620, name: "突刺", lunge: 940, lungeDur: 0.20 }
      ],
      comboWindow: 0.55,          // 收招后多久内再按可接下一段
      atkRange: 64, atkArc: 1.5,

      // 闪避（Hades 的核心防御）
      dashSpeed: 700, dashDuration: 0.15,
      dashCooldown: 0.22, dashIFrame: 0.19,
      dashStrikeDmg: 30, dashStrikeKb: 380,

      // Q 重击 Nova Smash
      novaDmg: 50, novaRadius: 98,
      novaWindup: 0.22, novaRecover: 0.34, novaKb: 420,

      // 右键 血石
      castDmg: 50, castSpeed: 640, castRadius: 30,
      castAmmo: 1, castFlyTime: 1.4, castAutoReturn: 3.0, castPickupR: 30,

      // F 神威
      gaugeMax: 100, gaugePerDmgDealt: 1.1, gaugePerDmgTaken: 1.6,
      callDuration: 5.0, callDps: 34, callRadius: 138,

      // 攻击吸附（Hades 的 attack magnetism）：落招瞬间朝最近目标拧 + 前冲朝它压
      magnetOn: true,
      magnetRange: 132,           // 搜索半径（战斗单位）
      magnetArc: 1.90,            // 只吸前方 ±109°
      magnetTurnMax: 0.70,        // 单次最多拧 40°（不硬拽 180°）
      magnetPull: 0.62,           // 前冲方向朝目标的混合比例
      backstabMul: 1.5,
      hitPause: 0.055, hurtFlash: 0.16,
      walkStun: 0.16              // 仅行走/待机时被击中才有短硬直
    },
    enemy: {
      attackWindup: 0.42,
      glintLead: 0.16,            // 接触前 160ms 兵刃一亮（可读性核心）
      kbTime: 0.20,           // 被击飞时长（期间不做 AI，否则位移立刻被抵消）
      knockbackDecay: 420,
      detect: 300,
      walkStun: 0.12
    },
    boss: {
      hp: 820, bodyR: 36,
      chargeTele: 1.05, chargeDur: 0.42, chargeSpeed: 900,
      stripW: 86, chargeDmg: 20, chargeKb: 300,
      slamTele: 1.15, slamR: 172, slamDmg: 30,
      skillCd: 2.1, decisionRange: 300,
      recoverCharge: 1.0, recoverSlam: 1.05,
      kbResist: 0.10, trackPhase: 0.45
    },
    world: { r: 12, playerR: 9 }
  };

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function len(x, y) { return Math.sqrt(x * x + y * y); }
  function ang(a, b) {
    var d = (b - a) % (Math.PI * 2);
    if (d > Math.PI) d -= Math.PI * 2;
    if (d < -Math.PI) d += Math.PI * 2;
    return d;
  }

  // ===== 造世界 =====
  function makeWorld(opt) {
    opt = opt || {};
    return {
      t: 0, dt: 1 / 60,
      player: {
        x: 0, y: 0, vx: 0, vy: 0, face: 0,
        hp: N.player.hp, hpMax: N.player.hpMax,
        // 攻击
        atkStep: 0, atkPhase: null, atkT: 0, atkBuf: false, comboT: 0, atkHitDone: false,
        // 攻击前冲（Hades 的前压感）：每段向前冲一段
        lungeT: 0, lungeDur: 0.15, lungeDx: 0, lungeDy: 0, lungeSpeed: 0,
        magnetTarget: null,
        // 闪避
        dashT: 0, dashCd: 0, dashDx: 0, dashDy: 0, dashIF: 0, dashAbilityUsed: false,
        // 重击
        novaPhase: null, novaT: 0,
        // 血石
        castAmmo: N.player.castAmmo, castCd: 0,
        // 神威
        gauge: 0, callT: 0,
        // 其他
        invulnT: 0, flash: 0, dead: false, stun: 0,
        hitPause: 0
      },
      castStones: [],
      enemies: [], projectiles: [], fx: [], pops: [],
      bounds: opt.bounds || { x0: -396, y0: -396, x1: 396, y1: 396 },
      obstacles: opt.obstacles || [],
      kills: 0, seed: 7, cleared: false
    };
  }

  // ===== 造敌人 =====
  function spawnEnemy(w, x, y, kind) {
    var e = {
      x: x, y: y, vx: 0, vy: 0, face: 0, kind: kind || "light",
      hp: 60, hpMax: 60, armor: false,
      state: "idle", windup: 0, glint: false, cd: 0, walk: 0,
      home: { x: x, y: y }, flash: 0, dead: false,
      walkStun: 0, shootCd: 0, kbT: 0
    };
    if (kind === "heavy") { e.hp = e.hpMax = 130; e.armor = true; e.range = 38; e.dmg = 12; e.speed = 96; }
    else if (kind === "ranged") { e.hp = e.hpMax = 45; e.range = 230; e.dmg = 8; e.speed = 78; }
    else { e.range = 34; e.dmg = 5; e.speed = 124; }
    if (kind === "boss") {
      e.hp = e.hpMax = N.boss.hp; e.armor = true;
      e.boss = true; e.range = 60; e.dmg = 22; e.speed = 108;
      e.skill = null; e.tele = 0; e.teleTotal = 0;
      e.cdx = 1; e.cdy = 0; e.chargeT = 0; e.slamR = 0;
      e.slamRMax = N.boss.slamR; e.stripW = N.boss.stripW;
      e.skillCd = 1.6;
    }
    w.enemies.push(e);
    return e;
  }

  function addPop(w, x, y, text, kind) {
    w.pops.push({ x: x, y: y, t: 0, life: 0.85, text: text, kind: kind || "hit", vy: -40 });
  }
  function addFx(w, x, y, kind, s, a) {
    w.fx.push({ x: x, y: y, t: 0, life: kind === "nova" || kind === "call" ? 0.42 : 0.26, kind: kind, s: s || 1, ang: a || 0 });
  }

  // ===== 打玩家（Hades 规则：受伤不打断动作）=====
  function damagePlayer(w, dmg, kx, ky) {
    var p = w.player;
    if (p.dead) return false;
    if (p.invulnT > 0) { addPop(w, p.x, p.y - 30, "闪避", "miss"); return false; }
    p.hp -= dmg;
    p.flash = N.player.hurtFlash;
    p.gauge = clamp(p.gauge + dmg * N.player.gaugePerDmgTaken, 0, N.player.gaugeMax);
    // Hades：攻击/闪避/施法途中不会被打断；只有行走与待机会短硬直
    if (p.atkPhase === null && p.novaPhase === null && p.dashT <= 0) p.stun = N.player.walkStun;
    if (kx || ky) { p.vx += kx * 0.5; p.vy += ky * 0.5; }
    addPop(w, p.x, p.y - 32, "-" + dmg, "hurt");
    if (p.hp <= 0) { p.hp = 0; p.dead = true; }
    return true;
  }

  // ===== 攻击结算 =====
  function resolveSwing(w, dmg, kb, isAoE, radius) {
    var p = w.player;
    var R = radius || N.player.atkRange;
    var any = false;
    for (var i = 0; i < w.enemies.length; i++) {
      var e = w.enemies[i];
      if (e.dead) continue;
      var dx = e.x - p.x, dy = e.y - p.y, d = len(dx, dy);
      if (d > R + N.world.r) continue;
      var toE = Math.atan2(dy, dx);
      if (!isAoE && Math.abs(ang(p.face, toE)) > N.player.atkArc) continue;

      var out = dmg;
      // 背刺：玩家站在敌人【背后】才算 —— 即「敌人朝向」与「敌人->玩家方向」近乎相反。
      // （早先写成比较"朝向玩家的方向"且判小于阈值 -> 正面砍也被判成背刺，伤害全虚高）
      var eFace = e.face || 0;
      var toPlayer = Math.atan2(p.y - e.y, p.x - e.x);
      var fromBehind = Math.abs(ang(eFace, toPlayer)) > Math.PI - 1.15;
      if (!isAoE && fromBehind) out = Math.round(dmg * N.player.backstabMul);

      hurtEnemy(w, e, out, kb, toE, fromBehind && !isAoE);
      any = true;
    }
    return any;
  }

  // 攻击吸附：挑前方最近的敌人
  function pickMagnetTarget(w) {
    if (!N.player.magnetOn) return null;
    var p = w.player, best = null, bestD = 1e9;
    for (var i = 0; i < w.enemies.length; i++) {
      var e = w.enemies[i];
      if (e.dead) continue;
      var dx = e.x - p.x, dy = e.y - p.y, d = len(dx, dy);
      if (d > N.player.magnetRange + N.world.r) continue;
      var toE = Math.atan2(dy, dx);
      if (Math.abs(ang(p.face, toE)) > N.player.magnetArc) continue;   // 背后不吸
      if (d < bestD) { bestD = d; best = e; }
    }
    return best;
  }

  function hurtEnemy(w, e, dmg, kb, dir, back) {
    e.hp -= dmg;
    e.flash = 0.12;
    addPop(w, e.x, e.y - 30, String(dmg), back ? "crit" : "hit");
    if (back) addPop(w, e.x, e.y - 46, "背刺", "crit");
    // armor（霸体）敌人不吃击退，也不硬直
    if (!e.armor) { e.walkStun = N.enemy.walkStun; }
    var mul = e.boss ? N.boss.kbResist : (e.armor ? 0.40 : 1);
    e.vx += Math.cos(dir) * kb * mul;
    e.vy += Math.sin(dir) * kb * mul;
    // 给一段"被击飞"时间：期间只做击退位移、不走 AI（否则下一帧自己走回来，看不出打退）
    if (kb > 0) e.kbT = Math.max(e.kbT, e.boss ? 0.12 : (e.armor ? 0.13 : N.enemy.kbTime));
    w.player.gauge = clamp(w.player.gauge + dmg * N.player.gaugePerDmgDealt, 0, N.player.gaugeMax);
    if (e.hp <= 0 && !e.dead) {
      e.dead = true; w.kills++;
      addFx(w, e.x, e.y, "burst", 1.3);
    }
  }

  // ===== 玩家动作 =====
  function startAttack(w) {
    var p = w.player;
    p.atkStep = 0; p.atkPhase = "windup";
    p.atkT = N.player.combo[0].windup; p.atkHitDone = false;
    p.comboT = 0;
    p.magnetTarget = pickMagnetTarget(w);      // 吸附：起手就锁定前方最近的敌人
  }

  function advanceCombo(w) {
    var p = w.player;
    var next = p.atkStep + 1;
    if (next >= N.player.combo.length) {          // 三连打完 -> 回到第一段
      p.atkPhase = null; p.atkStep = 0; p.comboT = 0; p.atkBuf = false;
      return;
    }
    p.atkStep = next; p.atkPhase = "windup";
    p.atkT = N.player.combo[next].windup; p.atkHitDone = false;
    p.magnetTarget = pickMagnetTarget(w);      // 每段重新选（原目标死了就换人）
  }

  function tryDashStrike(w) {
    // 闪避中/刚闪避后按攻击 = 突刺（Hades: Dash-Strike）
    var p = w.player;
    var dir = Math.atan2(p.vy, p.vx);
    if (len(p.vx, p.vy) < 40) dir = p.face;
    // 突刺同样吸附：朝目标拧一下（限幅）
    var mt2 = pickMagnetTarget(w);
    if (mt2) {
      var toT2 = Math.atan2(mt2.y - p.y, mt2.x - p.x);
      var dl2 = ang(dir, toT2), lim2 = N.player.magnetTurnMax;
      if (dl2 > lim2) dl2 = lim2; else if (dl2 < -lim2) dl2 = -lim2;
      dir += dl2;
      p.face = dir;
    }
    p.atkPhase = "recover"; p.atkT = 0.20;      // 走收招相，防止连按
    p.atkHitDone = true;
    var hit = false;
    for (var i = 0; i < w.enemies.length; i++) {
      var e = w.enemies[i];
      if (e.dead) continue;
      var dx = e.x - p.x, dy = e.y - p.y, d = len(dx, dy);
      if (d > N.player.atkRange + 14 + N.world.r) continue;
      var toE = Math.atan2(dy, dx);
      if (Math.abs(ang(dir, toE)) > N.player.atkArc) continue;
      var out = N.player.dashStrikeDmg;
      var behind = Math.abs(ang(e.face || 0, Math.atan2(p.y - e.y, p.x - e.x))) > Math.PI - 1.15;
      if (behind) out = Math.round(out * N.player.backstabMul);
      hurtEnemy(w, e, out, N.player.dashStrikeKb, toE, behind);
      hit = true;
    }
    addFx(w, p.x + Math.cos(dir) * 26, p.y + Math.sin(dir) * 26, "slash", 1.1, dir);
    if (hit) p.hitPause = N.player.hitPause;
    return true;
  }

  function tryDash(w, dx, dy) {
    var p = w.player;
    if (p.dashCd > 0 || p.dashT > 0) return false;
    var L = len(dx, dy);
    if (L < 0.01) { dx = Math.cos(p.face); dy = Math.sin(p.face); L = 1; }
    // 最高优先级：清掉攻击/重击状态（Hades：dash 可取消一切收招）
    p.atkPhase = null; p.atkBuf = false; p.novaPhase = null; p.lungeT = 0;
    p.dashCd = N.player.dashCooldown + N.player.dashDuration;
    p.dashT = N.player.dashDuration;
    p.dashIF = N.player.dashIFrame;
    p.dashAbilityUsed = false;
    p.dashDx = dx / L; p.dashDy = dy / L;
    p.vx = p.dashDx * N.player.dashSpeed;
    p.vy = p.dashDy * N.player.dashSpeed;
    addFx(w, p.x, p.y, "dash", 1);
    return true;
  }

  function tryNova(w) {
    // Q = Special: Nova Smash
    var p = w.player;
    if (p.novaPhase !== null || p.dead) return false;
    p.novaPhase = "windup"; p.novaT = N.player.novaWindup;
    return true;
  }

  function tryCast(w) {
    // 右键 = Cast: 发出血石（有弹药才可发）
    var p = w.player;
    if (p.castAmmo <= 0 || p.castCd > 0 || p.dead) return false;
    p.castAmmo--;
    p.castCd = 0.24;
    var a = p.face;
    w.castStones.push({
      x: p.x + Math.cos(a) * 26, y: p.y + Math.sin(a) * 26,
      vx: Math.cos(a) * N.player.castSpeed, vy: Math.sin(a) * N.player.castSpeed,
      t: 0, stuckTo: null, life: N.player.castAutoReturn, hit: false
    });
    addFx(w, p.x, p.y, "cast", 1, a);
    return true;
  }

  function tryCall(w) {
    var p = w.player;
    if (p.gauge < N.player.gaugeMax || p.callT > 0 || p.dead) return false;
    p.gauge = 0;
    p.callT = N.player.callDuration;
    addFx(w, p.x, p.y, "call", 3);
    addPop(w, p.x, p.y - 46, "神威", "crit");
    return true;
  }

  // ===== 世界推进 =====
  function tick(w, input) {
    input = input || {};
    var p = w.player;
    var dt = w.dt;

    var sim = dt;
    if (p.hitPause > 0) { p.hitPause -= dt; sim = dt * 0.14; }
    w.t += sim;

    // 计时器
    p.dashCd = Math.max(0, p.dashCd - dt);
    p.dashT = Math.max(0, p.dashT - dt);
    p.dashIF = Math.max(0, p.dashIF - dt);
    p.castCd = Math.max(0, p.castCd - dt);
    p.invulnT = Math.max(0, p.invulnT - dt);
    p.flash = Math.max(0, p.flash - dt);
    p.stun = Math.max(0, p.stun - dt);
    p.comboT = Math.max(0, p.comboT - dt);
    if (p.callT > 0) p.callT = Math.max(0, p.callT - dt);
    if (p.comboT <= 0 && p.atkPhase === null) { p.atkStep = 0; p.atkBuf = false; }

    // ── 闪避（最高优先级，任何状态都能起手）──
    if (input.dash) tryDash(w, input.mx || 0, input.my || 0);

    // ── 移动 ──
    if (p.dashT > 0) {
      // 闪避期间速度由 tryDash 给定，按 dwell 衰减
      p.x += p.dashDx * N.player.dashSpeed * sim;
      p.y += p.dashDy * N.player.dashSpeed * sim;
      p.vx = p.dashDx * N.player.dashSpeed; p.vy = p.dashDy * N.player.dashSpeed;
    } else if (p.stun > 0) {
      p.vx *= Math.pow(0.05, dt); p.vy *= Math.pow(0.05, dt);
      p.x += p.vx * sim; p.y += p.vy * sim;
    } else {
      var mx = input.mx || 0, my = input.my || 0, L = len(mx, my);
      if (L > 0.01) {
        var tx = mx / L * N.player.moveSpeed, ty = my / L * N.player.moveSpeed;
        var a = N.player.accel * dt;
        p.vx += clamp(tx - p.vx, -a, a);
        p.vy += clamp(ty - p.vy, -a, a);
      } else {
        var a2 = N.player.decel * dt;
        p.vx += clamp(-p.vx, -a2, a2);
        p.vy += clamp(-p.vy, -a2, a2);
      }
      p.x += p.vx * sim; p.y += p.vy * sim;
    }
    // ── 攻击前冲位移（叠加在常规移动之上，闪避时不叠加）──
    if (p.lungeT > 0 && p.dashT <= 0) {
      p.lungeT -= dt;
      var lk = Math.max(0, p.lungeT / Math.max(0.001, p.lungeDur));
      p.x += p.lungeDx * p.lungeSpeed * lk * sim;
      p.y += p.lungeDy * p.lungeSpeed * lk * sim;
    } else if (p.lungeT > 0) { p.lungeT = 0; }

    p.x = clamp(p.x, w.bounds.x0 + 20, w.bounds.x1 - 20);
    p.y = clamp(p.y, w.bounds.y0 + 20, w.bounds.y1 - 20);

    // ── 朝向：鼠标优先，且【与移动完全解耦】──
    // aimDir 是"屏幕中心 -> 光标"换算出来的世界方向（不含位置信息），
    // 所以无论角色怎么跑、怎么后撤，朝向都只由鼠标决定。
    if (input.aimDir) {
      var wd = Math.atan2(input.aimDir.y, input.aimDir.x);
      p.face += ang(p.face, wd) * Math.min(1, dt * 30);
    } else if (input.aim) {
      var want = Math.atan2(input.aim.y - p.y, input.aim.x - p.x);
      p.face += ang(p.face, want) * Math.min(1, dt * 24);
    } else if (len(p.vx, p.vy) > 30) {
      var want2 = Math.atan2(p.vy, p.vx);
      p.face += ang(p.face, want2) * Math.min(1, dt * 14);
    }

    // ── 攻击（三连击 + 闪避突刺）──
    if (input.attack) {
      if (p.dashT > 0) {
        if (!p.dashAbilityUsed) { p.dashAbilityUsed = true; p.dashIF = 0; tryDashStrike(w); }
      } else if (p.atkPhase === null) {
        startAttack(w);
      } else if (p.atkPhase === "recover") {
        p.atkBuf = true;                       // 收招期缓冲下一段
      }
    }
    if (p.atkPhase !== null) {
      p.atkT -= dt;
      var cfg = N.player.combo[p.atkStep];
      if (p.atkPhase === "windup" && p.atkT <= 0) {
        p.atkPhase = "active"; p.atkT = cfg.active;
      } else if (p.atkPhase === "active") {
        if (!p.atkHitDone) {
          p.atkHitDone = true;
          // ── 攻击吸附：落招瞬间把朝向拧向目标（限幅，不硬拽），命中判定用的是拧过的朝向 ──
          var mt = (p.magnetTarget && !p.magnetTarget.dead) ? p.magnetTarget : null;
          if (mt) {
            var toT = Math.atan2(mt.y - p.y, mt.x - p.x);
            var dl = ang(p.face, toT), lim = N.player.magnetTurnMax;
            if (dl > lim) dl = lim; else if (dl < -lim) dl = -lim;
            p.face += dl;
          }
          var hit = resolveSwing(w, cfg.dmg, cfg.kb, false, 0);
          addFx(w, p.x + Math.cos(p.face) * 28, p.y + Math.sin(p.face) * 28, "slash",
                p.atkStep === 2 ? 1.35 : 1, p.face);
          if (hit) p.hitPause = N.player.hitPause;
          // 攻击前冲：一段有时长的位移（旧的一帧冲量 3 帧就衰减掉，约 0.14 世界单位，等于没有）
          p.lungeT = cfg.lungeDur; p.lungeDur = cfg.lungeDur;
          p.lungeSpeed = cfg.lunge;
          var lx = Math.cos(p.face), ly = Math.sin(p.face);
          if (mt) {                                   // 前冲方向朝目标混合 -> 自动贴上去
            var tdx = mt.x - p.x, tdy = mt.y - p.y, tdl = len(tdx, tdy) || 1;
            var ka = N.player.magnetPull;
            var bx = lx * (1 - ka) + (tdx / tdl) * ka;
            var by = ly * (1 - ka) + (tdy / tdl) * ka;
            var bl = len(bx, by) || 1;
            lx = bx / bl; ly = by / bl;
          }
          p.lungeDx = lx; p.lungeDy = ly;
        }
        if (p.atkT <= 0) { p.atkPhase = "recover"; p.atkT = cfg.recover; }
      } else if (p.atkPhase === "recover") {
        if (p.atkT <= 0) {
          if (p.atkBuf) advanceCombo(w);
          else { p.atkPhase = null; p.comboT = N.player.comboWindow; }
        }
      }
    }

    // ── Q 重击 Nova Smash ──
    if (p.novaPhase !== null) {
      p.novaT -= dt;
      if (p.novaPhase === "windup" && p.novaT <= 0) {
        // 落招：自身周围 AoE（不吃背刺）
        resolveSwing(w, N.player.novaDmg, N.player.novaKb, true, N.player.novaRadius);
        addFx(w, p.x, p.y, "nova", 3);
        p.hitPause = N.player.hitPause;
        p.novaPhase = "recover"; p.novaT = N.player.novaRecover;
      } else if (p.novaPhase === "recover" && p.novaT <= 0) {
        p.novaPhase = null;
      }
    }

    // ── 右键 血石 ──
    if (input.cast) {
      if (p.dashT > 0) { p.dashAbilityUsed = true; p.dashIF = 0; }
      tryCast(w);
    }
    // ── Q 与 F ──
    if (input.special) { if (p.dashT > 0) { p.dashAbilityUsed = true; p.dashIF = 0; } tryNova(w); }
    if (input.call) tryCall(w);

    // ── 无敌帧：每帧从各来源【重新求最大】，而不是往旧值上累加 ──
    // 关键：闪避中一旦攻击/施法，dashIF 已被清零 -> 无敌必须【立即】失效（Hades 规则）。
    p.invulnT = Math.max(p.dashIF, p.callT > 0 ? 0.05 : 0);
    if (p.callT > 0) {
      var aura = N.player.callDps * dt, R2 = N.player.callRadius;
      for (var q = 0; q < w.enemies.length; q++) {
        var eq = w.enemies[q];
        if (eq.dead) continue;
        if (len(eq.x - p.x, eq.y - p.y) < R2) hurtEnemy(w, eq, Math.round(aura * 10) / 10, 0, 0, false);
      }
      for (var q2 = w.projectiles.length - 1; q2 >= 0; q2--) {
        var pr = w.projectiles[q2];
        if (len(pr.x - p.x, pr.y - p.y) < R2) w.projectiles.splice(q2, 1);
      }
    }

    // ── 血石飞行 / 钉住 / 拾回 ──
    for (var s = w.castStones.length - 1; s >= 0; s--) {
      var st = w.castStones[s];
      st.life -= dt;
      if (st.stuckTo && st.stuckTo.dead) { st.stuckTo = null; }      // 宿主死了就落地
      if (st.stuckTo) {
        st.x = st.stuckTo.x + (st.ox || 0); st.y = st.stuckTo.y + (st.oy || 0);
      } else {
        st.t += dt;
        st.x += st.vx * dt; st.y += st.vy * dt;
        st.vx *= Math.pow(0.02, dt); st.vy *= Math.pow(0.02, dt);
        if (!st.hit) {
          for (var k = 0; k < w.enemies.length; k++) {
            var e2 = w.enemies[k];
            if (e2.dead) continue;
            if (len(e2.x - st.x, e2.y - st.y) < N.player.castRadius + N.world.r) {
              hurtEnemy(w, e2, N.player.castDmg, 120, Math.atan2(e2.y - st.y, e2.x - st.x), false);
              st.hit = true; st.stuckTo = e2;
              st.ox = st.x - e2.x; st.oy = st.y - e2.y;
              addFx(w, st.x, st.y, "burst", 1);
              break;
            }
          }
        }
      }
      // 拾回：走过去或闪避经过
      if (len(p.x - st.x, p.y - st.y) < N.player.castPickupR || st.life <= 0) {
        w.castStones.splice(s, 1);
        p.castAmmo = Math.min(N.player.castAmmo, p.castAmmo + 1);
        addFx(w, p.x, p.y, "pickup", 1);
      }
    }

    // ── 敌人 ──
    for (var i = 0; i < w.enemies.length; i++) {
      var e = w.enemies[i];
      if (e.dead) continue;
      e.flash = Math.max(0, e.flash - dt);
      e.walkStun = Math.max(0, e.walkStun - dt);

      // 击退窗口：只做位移、跳过 AI，衰减也更慢，打退才看得出来
      if (e.kbT > 0) {
        e.kbT = Math.max(0, e.kbT - dt);
        e.x += e.vx * dt; e.y += e.vy * dt;
        e.vx *= Math.pow(0.02, dt); e.vy *= Math.pow(0.02, dt);
        var erb = e.boss ? N.boss.bodyR : N.world.r;
        e.x = clamp(e.x, w.bounds.x0 + erb, w.bounds.x1 - erb);
        e.y = clamp(e.y, w.bounds.y0 + erb, w.bounds.y1 - erb);
        e.state = "chase"; e.glint = false;
        continue;
      }
      e.x += e.vx * dt; e.y += e.vy * dt;
      e.vx *= Math.pow(0.0009, dt); e.vy *= Math.pow(0.0009, dt);
      var er = e.boss ? N.boss.bodyR : N.world.r;
      e.x = clamp(e.x, w.bounds.x0 + er, w.bounds.x1 - er);
      e.y = clamp(e.y, w.bounds.y0 + er, w.bounds.y1 - er);
      if (e.walkStun > 0) continue;

      var dxp = p.x - e.x, dyp = p.y - e.y, dp = len(dxp, dyp);

      if (!e.boss && dp > N.enemy.detect && len(e.x - e.home.x, e.y - e.home.y) < 420) {
        var dh = len(e.home.x - e.x, e.home.y - e.y);
        if (dh > 8) {
          e.x += (e.home.x - e.x) / dh * e.speed * dt;
          e.y += (e.home.y - e.y) / dh * e.speed * dt;
        }
        e.state = "idle"; e.glint = false;
        continue;
      }

      // BOSS 双技能
      if (e.boss) {
        if (e.skillCd > 0) e.skillCd -= dt;
        if (e.state === "windup_skill") {
          e.tele -= dt;
          if (e.skill === "charge") {
            if (e.tele > e.teleTotal * (1 - N.boss.trackPhase)) {
              var ta = Math.atan2(p.y - e.y, p.x - e.x);
              e.cdx += (Math.cos(ta) - e.cdx) * Math.min(1, dt * 5);
              e.cdy += (Math.sin(ta) - e.cdy) * Math.min(1, dt * 5);
              var tl = len(e.cdx, e.cdy) || 1; e.cdx /= tl; e.cdy /= tl;
            }
          } else if (e.skill === "slam") {
            e.slamR = e.slamRMax * clamp(1 - e.tele / e.teleTotal, 0, 1);
          }
          if (e.tele <= 0) {
            if (e.skill === "charge") { e.state = "charging"; e.chargeT = N.boss.chargeDur; }
            else {
              if (dp < e.slamRMax) damagePlayer(w, N.boss.slamDmg, 0, 0);
              addFx(w, e.x, e.y, "slam", 3);
              e.slamR = 0; e.skill = null; e.state = "recover";
              e.cd = N.boss.recoverSlam; e.skillCd = N.boss.skillCd;
            }
          }
          continue;
        }
        if (e.state === "charging") {
          e.chargeT -= dt;
          e.x += e.cdx * N.boss.chargeSpeed * dt;
          e.y += e.cdy * N.boss.chargeSpeed * dt;
          e.x = clamp(e.x, w.bounds.x0 + N.boss.bodyR, w.bounds.x1 - N.boss.bodyR);
          e.y = clamp(e.y, w.bounds.y0 + N.boss.bodyR, w.bounds.y1 - N.boss.bodyR);
          if (len(p.x - e.x, p.y - e.y) < N.boss.bodyR + N.world.playerR) {
            damagePlayer(w, N.boss.chargeDmg, e.cdx * N.boss.chargeKb, e.cdy * N.boss.chargeKb);
          }
          if (e.chargeT <= 0) {
            e.skill = null; e.state = "recover";
            e.cd = N.boss.recoverCharge; e.skillCd = N.boss.skillCd;
          }
          continue;
        }
        if (e.skillCd <= 0 && dp < N.boss.decisionRange && e.state !== "windup") {
          w.seed = (w.seed * 1103515245 + 12345) & 0x7fffffff;
          e.skill = (dp < 150 || w.seed % 2 === 0) ? "slam" : "charge";
          if (e.skill === "charge") {
            var ca = Math.atan2(p.y - e.y, p.x - e.x);
            e.cdx = Math.cos(ca); e.cdy = Math.sin(ca);
            e.teleTotal = N.boss.chargeTele;
          } else { e.slamR = 0; e.teleTotal = N.boss.slamTele; }
          e.tele = e.teleTotal; e.state = "windup_skill"; e.glint = false;
          addFx(w, e.x, e.y, "intent", 1);
          continue;
        }
      }

      // 蓄势 / 落招
      if (e.state === "windup") {
        e.windup -= dt;
        e.glint = e.windup <= N.enemy.glintLead;
        if (e.windup <= 0) {
          if (e.kind === "ranged") {
            // 远程：放出可躲的弹体
            var fa = Math.atan2(dyp, dxp);
            w.projectiles.push({
              x: e.x, y: e.y, vx: Math.cos(fa) * 240, vy: Math.sin(fa) * 240,
              dmg: e.dmg, life: 2.6, r: 10
            });
          } else if (dp < e.range + N.world.playerR + 12) {
            damagePlayer(w, e.dmg, Math.cos(Math.atan2(dyp, dxp)) * 120, Math.sin(Math.atan2(dyp, dxp)) * 120);
          }
          e.state = "recover"; e.cd = 0.62 + Math.random() * 0.4; e.glint = false;
        }
        continue;
      }
      if (e.state === "recover") {
        e.cd -= dt;
        if (e.cd <= 0) e.state = "chase";
        continue;
      }

      e.face = Math.atan2(dyp, dxp);
      if (e.kind === "ranged" && dp < 210) {
        // 远程保持距离
        e.x -= Math.cos(e.face) * e.speed * dt;
        e.y -= Math.sin(e.face) * e.speed * dt;
        e.state = "chase";
      } else if (dp > e.range + N.world.playerR) {
        var side = 0;
        for (var kk = 0; kk < w.enemies.length; kk++) {
          var o = w.enemies[kk];
          if (o !== e && !o.dead && o.state === "windup") side += 1;
        }
        e.x += Math.cos(e.face + (side > 0 ? 0.7 : 0)) * e.speed * dt;
        e.y += Math.sin(e.face + (side > 0 ? 0.7 : 0)) * e.speed * dt;
        e.walk += dt * 6;
        e.state = "chase";
      } else if (e.cd <= 0) {
        e.state = "windup"; e.windup = N.enemy.attackWindup; e.glint = false;
      } else {
        e.cd -= dt;
      }
    }

    // 敌人互相分离
    for (var a3 = 0; a3 < w.enemies.length; a3++) {
      for (var b3 = a3 + 1; b3 < w.enemies.length; b3++) {
        var A = w.enemies[a3], B = w.enemies[b3];
        if (A.dead || B.dead) continue;
        var ddx = B.x - A.x, ddy = B.y - A.y, dd = len(ddx, ddy);
        if (dd > 0.01 && dd < N.world.r * 2.2) {
          var push = (N.world.r * 2.2 - dd) / 2, ux = ddx / dd, uy = ddy / dd;
          A.x -= ux * push; A.y -= uy * push; B.x += ux * push; B.y += uy * push;
        }
      }
    }

    // 弹体
    for (var pi = w.projectiles.length - 1; pi >= 0; pi--) {
      var pj = w.projectiles[pi];
      pj.x += pj.vx * dt; pj.y += pj.vy * dt;
      pj.life -= dt;
      if (len(pj.x - p.x, pj.y - p.y) < pj.r + N.world.playerR) {
        damagePlayer(w, pj.dmg, pj.vx * 0.4, pj.vy * 0.4);
        w.projectiles.splice(pi, 1); continue;
      }
      if (pj.life <= 0) w.projectiles.splice(pi, 1);
    }

    // 特效 / 飘字
    w.fx.forEach(function (f) { f.t += dt; });
    w.fx = w.fx.filter(function (f) { return f.t < f.life; });
    w.pops.forEach(function (o) { o.t += dt; o.y += o.vy * dt; o.vy += 62 * dt; });
    w.pops = w.pops.filter(function (o) { return o.t < o.life; });

    if (w.enemies.length > 0 && w.enemies.every(function (e) { return e.dead; })) w.cleared = true;
    return w;
  }

  return {
    N: N, makeWorld: makeWorld, spawnEnemy: spawnEnemy, tick: tick,
    pickMagnetTarget: pickMagnetTarget,
    addPop: addPop, addFx: addFx, clamp: clamp, len: len, ang: ang,
    damagePlayer: damagePlayer
  };
})();
if (typeof module !== "undefined") module.exports = JH;
