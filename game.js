/* ============================================================
   合成大红中 —— 头像合成小游戏
   物理引擎：Matter.js  音效：Web Audio API（实时合成）
   ============================================================ */
/* global Matter */
(() => {
  'use strict';

  const { Engine, Bodies, Composite, Events, Body, Sleeping } = Matter;

  /* ---------------- 基础配置 ---------------- */
  const debugMode = new URLSearchParams(window.location.search).has('debug');
  const tuning = (debugMode && window.__suikaTuning) || {};
  const W = tuning.width ?? 600;
  const H = tuning.height ?? 1000;
  const WALL = 80;
  const WALL_INSET = 3; // 给接触求解留出余量，避免静止球反复触发越界修正。
  const dangerY = tuning.dangerY ?? 180;
  const DANGER_LIMIT_MS = tuning.baseLimitMs ?? 1200;
  const GRACE_PER_HIGH_DROP_MS = tuning.highDropGraceMs ?? 30;
  const HIGH_DROP_LIMIT = 10;
  const HIGH_DROP_THRESHOLD = 4;
  const AIMED_PAIR_THRESHOLD = 12;
  const COMBO_MULTIPLIERS = [1, 1.5, 2, 3, 4, 5];
  const FIRST_CLEAR = 4;
  const LAST_CLEAR = 6;
  const SPAWN_Y = tuning.spawnY ?? 90; // 待投球位于顶部投放区中央
  const MAX_LEVEL = 10;
  const DROP_POOL = 5;       // 只会随机投放前 5 级
  const BOX_LEVEL = 0;       // 王纸箱单独占用 0 号，普通球仍从 1 级开始
  const BOX_SCORE = 10000;
  const STEP = 1000 / 60;
  const DROP_COOLDOWN_MS = 320;
  const DROP_BUFFER_MS = 110;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const TAU = Math.PI * 2;
  const BALANCE_SLOPE = Math.tan(6 * Math.PI / 180);
  const ROLL_NUDGE = 0.9; // 每个物理步的水平速度增量

  const LEVELS = [
    { file: 'assets/wang-zhixiang.jpg', name: '王纸箱', r: 66,  color: '#73fbe2' },
    { file: 'assets/lv01.png', name: '叔叔',   r: 40,  color: '#79c7e3', score: 0 },
    { file: 'assets/lv02.png', name: '米雪锦', r: 52,  color: '#7fd6a5', score: 10 },
    { file: 'assets/lv03.png', name: '丁真',   r: 66,  color: '#ffd166', score: 20 },
    { file: 'assets/lv04.png', name: '网管',   r: 79,  color: '#f4a261', score: 30 },
    { file: 'assets/lv05.png', name: '为民',   r: 87,  color: '#e76f51', score: 50 },
    { file: 'assets/lv06.png', name: 'QS',     r: 111, color: '#c98bb9', score: 80 },
    { file: 'assets/lv07.png', name: '伊利',   r: 120, color: '#9b7bff', score: 120 },
    { file: 'assets/lv08.png', name: '猴子',   r: 132, color: '#4d9bff', score: 170 },
    { file: 'assets/lv09.png', name: '亮号',   r: 150, color: '#ffb703', score: 240 },
    { file: 'assets/lv10.png', name: '红中',   r: 181, color: '#e63946', score: 360 },
  ];

  if (tuning.radii) {
    LEVELS.forEach((level, index) => {
      level.r = tuning.radii[index === BOX_LEVEL ? 3 : index];
    });
  }
  const uniformDrops = Array(DROP_POOL).fill(1 / DROP_POOL);
  const rewardAim = tuning.rewardAim ?? true;

  const $ = (sel) => document.querySelector(sel);

  const canvas = $('#game');
  const ctx = canvas.getContext('2d', { alpha: false });
  const background = document.createElement('canvas');
  let resizePending = true;
  const scoreEl = $('#score');
  const comboEl = $('#combo');
  const clearTargets = [$('#clear1'), $('#clear2'), $('#clear3')];
  const bestEl = $('#best');
  const nextImg = $('#nextImg');
  const boxButton = $('#boxSkill');
  const boxHint = $('#boxHint');
  const jokerEffect = $('#jokerEffect');
  const soundBtn = $('#soundBtn');
  const startBtn = $('#startBtn');
  const againBtn = $('#againBtn');
  const continueBtn = $('#continueBtn');
  const winAgainBtn = $('#winAgainBtn');
  const restartBtn = $('#restartBtn');
  const startOverlay = $('#startOverlay');
  const overOverlay = $('#overOverlay');
  const winOverlay = $('#winOverlay');
  const banner9 = $('#banner9');
  const finalScoreEl = $('#finalScore');
  const newBestEl = $('#newBest');

  const store = {
    get(key, fallback) {
      try {
        const v = localStorage.getItem(key);
        return v === null ? fallback : v;
      } catch (e) { return fallback; }
    },
    set(key, value) {
      try { localStorage.setItem(key, value); } catch (e) { /* 忽略 */ }
    },
  };

  /* ---------------- 音效（Web Audio 实时合成） ---------------- */
  const AudioFX = (() => {
    let audioCtx = null;
    let master = null;
    let noiseBuf = null;
    let lastMergeAt = -1;
    let fanfareUntil = 0;
    const comboNotes = [587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51];
    let muted = store.get('dhz_muted', '0') === '1';

    function unlock() {
      try {
        if (!audioCtx) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!AC) return;
          audioCtx = new AC();
          master = audioCtx.createGain();
          master.gain.value = muted ? 0 : 0.55;
          master.connect(audioCtx.destination);

          const len = Math.floor(audioCtx.sampleRate * 0.3);
          noiseBuf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
          const data = noiseBuf.getChannelData(0);
          for (let i = 0; i < len; i++) {
            data[i] = (Math.random() * 2 - 1) * (1 - i / len);
          }
        }
        if (audioCtx.state === 'suspended') audioCtx.resume();
      } catch (e) { /* 音频不可用时静默降级 */ }
    }

    function tone(freq, dur, opts = {}) {
      if (!audioCtx || muted) return;
      const { type = 'sine', gain = 0.18, when = 0, slideTo = 0, attack = 0.008, peak = 0 } = opts;
      try {
        const t0 = audioCtx.currentTime + when;
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0);
        if (peak) osc.frequency.exponentialRampToValueAtTime(peak, t0 + dur * 0.55);
        if (slideTo) {
          osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
        }
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(gain, t0 + attack);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g).connect(master);
        osc.start(t0);
        osc.stop(t0 + dur + 0.05);
      } catch (e) { /* 忽略 */ }
    }

    function noise(dur = 0.12, gain = 0.15, freq = 900, when = 0) {
      if (!audioCtx || muted) return;
      try {
        const t0 = audioCtx.currentTime + when;
        const src = audioCtx.createBufferSource();
        src.buffer = noiseBuf;
        const filter = audioCtx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = freq;
        const g = audioCtx.createGain();
        g.gain.setValueAtTime(gain, t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        src.connect(filter).connect(g).connect(master);
        src.start(t0);
        src.stop(t0 + dur + 0.02);
      } catch (e) { /* 忽略 */ }
    }

    function comboAccent(combo) {
      const note = comboNotes[Math.min(combo - 2, comboNotes.length - 1)];
      tone(note, 0.22, { gain: 0.11, when: 0.035 });
      if (combo === 4) {
        // 爆破：低音下坠，叠一声短促的气浪。
        tone(175, 0.26, { type: 'triangle', gain: 0.19, slideTo: 42 });
        noise(0.21, 0.16, 1600);
      } else if (combo === 5) {
        // 烟花：先升空，再分两次炸开。
        tone(640, 0.19, { gain: 0.075, slideTo: 1750, attack: 0.06 });
        noise(0.15, 0.12, 4200, 0.16);
        noise(0.12, 0.09, 5600, 0.24);
        tone(1760, 0.19, { gain: 0.055, when: 0.2 });
      } else if (combo === 6) {
        // 欢呼：几道错开的滑音先上扬再回落。
        [310, 392, 466, 523].forEach((freq, i) => {
          tone(freq, 0.5, {
            type: 'triangle', gain: 0.055, when: i * 0.035, attack: 0.16,
            peak: freq * 1.9, slideTo: freq * 1.24,
          });
        });
        noise(0.28, 0.06, 2500, 0.12);
      } else if (combo >= 7) {
        tone(note * 1.5, 0.14, { gain: 0.045, when: 0.085 });
      }
    }

    return {
      unlock,
      isMuted: () => muted,
      toggle() {
        muted = !muted;
        store.set('dhz_muted', muted ? '1' : '0');
        if (master) master.gain.value = muted ? 0 : 0.55;
        return muted;
      },
      click() {
        tone(720, 0.07, { type: 'sine', gain: 0.07 });
      },
      drop() {
        noise(0.13, 0.1, 650);
        tone(190, 0.11, { type: 'sine', gain: 0.1, slideTo: 110 });
      },
      merge(level, combo = 1) {
        if (!audioCtx || muted) return;
        const now = audioCtx.currentTime;
        const rapid = now - lastMergeAt < 0.06;
        lastMergeAt = now;
        // 密集合成保留升调和关键档奖励，避免重复叠加基础音。
        if (now < fanfareUntil) return;
        if (level < 9 && combo >= 2 && (!rapid || combo <= 6)) comboAccent(combo);
        if (rapid) return;
        const base = 280 + level * 42;
        tone(base, 0.16, { type: 'triangle', gain: 0.2, slideTo: base * 1.35 });
        tone(base * 2, 0.12, { type: 'sine', gain: 0.09, when: 0.02, slideTo: base * 2.2 });
        if (level >= 7) {
          tone(base * 2.6, 0.2, { type: 'sine', gain: 0.07, when: 0.04 });
        }
      },
      rescue() {
        if (!audioCtx || muted || audioCtx.currentTime < fanfareUntil) return;
        tone(392, 0.12, { gain: 0.09, slideTo: 523.25 });
        tone(783.99, 0.2, { gain: 0.08, when: 0.075 });
      },
      win9() {
        if (!audioCtx || muted || audioCtx.currentTime < fanfareUntil) return;
        fanfareUntil = audioCtx.currentTime + 0.9;
        const seq = [523.25, 659.25, 783.99, 1046.5, 1318.51];
        seq.forEach((f, i) => tone(f, 0.3, { type: 'triangle', gain: 0.15, when: i * 0.09 }));
        tone(1046.5, 0.5, { type: 'sine', gain: 0.09, when: 0.5 });
        noise(0.04, 0.05, 6000, 0.02);
      },
      win10() {
        if (!audioCtx || muted) return;
        fanfareUntil = audioCtx.currentTime + 1.8;
        const seq = [392, 523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 2093];
        seq.forEach((f, i) => tone(f, 0.42, { type: 'triangle', gain: 0.16, when: i * 0.11 }));
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
          tone(f, 0.9, { type: 'sine', gain: 0.07, when: 1 + i * 0.015 });
        });
        noise(0.6, 0.08, 5000, 1);
      },
      gameOver() {
        [392, 329.63, 261.63, 196].forEach((f, i) => {
          tone(f, 0.45, { type: 'sine', gain: 0.14, when: i * 0.16 });
        });
      },
    };
  })();

  /* ---------------- 游戏状态 ---------------- */
  let engine = null;
  let world = null;
  let sprites = [];

  let state = 'ready';            // ready | playing | paused | over
  let score = 0;
  let best = Number(store.get('dhz_best', '0')) || 0;
  let bestAtRoundStart = best;

  let currentLevel = 1;
  let nextLevel = 2;
  let boxSkill = 'locked';
  // 保留指针原始位置，换球后用新半径重新算边界。
  let targetX = W / 2;
  let activePointer = null;
  const heldArrows = new Set();
  let aimSpeed = 0; // 逻辑坐标单位 / 毫秒
  let dropReadyAt = 0;
  let queuedX = null;

  const balls = new Set();
  let drawOrder = null;
  const nudgedPairs = new WeakSet();
  let pendingMerges = [];
  let particles = [];
  let rings = [];
  let floaters = [];
  let confetti = [];

  let dangerMs = 0;
  let highDrops = 0;
  let aimedPairs = 0;
  let dangerActive = false;
  let combo = 0;
  let mergeCount = 0;
  let roundPeak = 0;
  // 难度记录仅在本次打开的页面内有效。
  const difficulty = { early: 0, late: 0 };
  let previousLoss = null;
  const pendingDrops = []; // 按投放顺序保留尚未判定的头像
  let winShown = false;
  let shake = 0;
  let bannerTimer = 0;
  let winRevealTimer = 0;

  let lastTime = 0;
  let accumulator = 0;

  /* ---------------- 工具 ---------------- */
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  function aimedLevel() {
    return boxSkill === 'selected' ? BOX_LEVEL : currentLevel;
  }

  function clampPreview(x, radius = LEVELS[aimedLevel()].r) {
    return clamp(x, radius + 8, W - radius - 8);
  }

  function finishPreviousRound() {
    // 提前重开不计失败，已有的辅助也不清空。
    if (!winShown && state !== 'over' && roundPeak < 9) return;
    if (roundPeak >= 9) difficulty.early = Math.max(0, difficulty.early - 0.5);
    if (winShown) difficulty.late = Math.max(0, difficulty.late - 0.5);

    // 只有连续卡在同一阶段才增加辅助，每局只结算一次。
    if (winShown || state !== 'over') {
      previousLoss = null;
      return;
    }
    const stage = roundPeak === 9 ? 'late' : 'early';
    if (previousLoss === stage) difficulty[stage] = Math.min(1, difficulty[stage] + 0.5);
    previousLoss = stage;
  }

  // 沿竖直投放路径找第一处接触，既用于判断配对，也用于估计堆高。
  function firstContact(x, radius) {
    let y = H - WALL_INSET - radius;
    let hit = null;
    for (const ball of balls) {
      const dx = ball.position.x - x;
      const span = radius + ball.circleRadius;
      if (Math.abs(dx) >= span) continue;
      const contactY = ball.position.y - Math.sqrt(span * span - dx * dx);
      if (contactY < y) {
        y = contactY;
        hit = ball;
      }
    }
    return { x, y, hit };
  }

  // 球堆压线时优先抬高入场点。只要球心还在画面内，就保持原来的瞄准线。
  function dropPath(aimX, level) {
    const radius = LEVELS[level].r;
    const x = clampPreview(aimX, radius);
    const path = firstContact(x, radius);
    if (path.y >= 1) return path;
    // 贴顶配对或前一颗正在落下时，只要新球能露出一部分，就从原列跟进。
    const canMerge = mergeBaseLevel(level, path.hit.plugin.level) !== null;
    if (path.y + radius > 1 && (canMerge || path.hit.velocity.y > 1)) return path;

    // 优先让球心进入画面。整行挤满时，再试能露出四分之一球身的缝隙。
    return nearestEntry(path, radius, 1) ?? nearestEntry(path, radius, 1 - radius / 2);
  }

  function nearestEntry(path, radius, minY) {
    if (path.y >= minY) return path;
    // 沿入场高度找左右两侧的切点，跳过相连的遮挡区间。
    let nearest = null;
    for (const side of [-1, 1]) {
      let option = path;
      while (option.y < minY) {
        const ball = option.hit;
        const span = radius + ball.circleRadius;
        const dy = Math.max(0, ball.position.y - minY);
        const dx = Math.sqrt(span * span - dy * dy) + 0.01;
        const nextX = ball.position.x + side * dx;
        if (nextX !== clampPreview(nextX, radius)) break;
        option = firstContact(nextX, radius);
      }
      if (option.y >= minY && (!nearest || Math.abs(option.x - path.x) < Math.abs(nearest.x - path.x))) {
        nearest = option;
      }
    }
    return nearest;
  }

  function canPairFromAbove(target) {
    return dropPath(target.position.x, target.plugin.level)?.hit === target;
  }

  // 返回合成前的普通球等级，王纸箱无论从哪一侧碰到目标都按目标升级。
  function mergeBaseLevel(a, b) {
    if (a === BOX_LEVEL || b === BOX_LEVEL) {
      const target = a === BOX_LEVEL ? b : a;
      return target >= 1 && target <= DROP_POOL ? target : null;
    }
    return a === b && a < MAX_LEVEL ? a : null;
  }

  // 抽查其他落点，看看同一个球能否再落下至少一个直径。
  function hasLowerSlot(y, radius) {
    const edge = clampPreview(0, radius);
    for (let i = 0; i <= 8; i++) {
      const otherX = edge + (W - 2 * edge) * i / 8;
      if (firstContact(otherX, radius).y >= y + 2 * radius) return true;
    }
    return false;
  }

  // 只看合出第 9 级前的落点。既要有叠高的困难，也要主动配对，
  // 避免单靠往高处扔球就能拿满 6 档后期辅助。
  function lateRelief() {
    const needed = highDrops - HIGH_DROP_THRESHOLD;
    const earned = aimedPairs - AIMED_PAIR_THRESHOLD;
    return Math.max(0, Math.min(needed, earned));
  }

  function dangerLimitMs() {
    if (roundPeak < 9) return DANGER_LIMIT_MS;
    return DANGER_LIMIT_MS + lateRelief() * GRACE_PER_HIGH_DROP_MS;
  }

  function dropChances(directPair) {
    if (winShown) return uniformDrops;
    // 接近危险线时，可配对球的加成取本局和连败辅助中的较大值。
    const relief = roundPeak >= 9
      ? lateRelief() / (HIGH_DROP_LIMIT - HIGH_DROP_THRESHOLD)
      : 0;
    const help = roundPeak >= 9 ? Math.max(difficulty.late, relief) : difficulty.early;
    let base = uniformDrops;
    if (rewardAim && roundPeak < 9) {
      // 投准同级球时更容易连续出同级，玩家可以为预告球留位。
      const repeat = directPair ? 0.38 : 0.12;
      const other = (1 - repeat) / (DROP_POOL - 1);
      base = uniformDrops.map((_, i) => i + 1 === nextLevel ? repeat : other);
    } else if (relief > 0) {
      // 看刚投下的球预计会变成几级，同时为已经给出的预告球留一次配对机会。
      const partner = directPair ? currentLevel + 1 : currentLevel;
      const chance = 0.20 * relief;
      base = Array(DROP_POOL).fill((1 - chance) / DROP_POOL);
      if (partner <= DROP_POOL) {
        base[partner - 1] += chance / 2;
        base[nextLevel - 1] += chance / 2;
      } else {
        // 5 级升成的 6 级不能从顶部投出。
        base[nextLevel - 1] += chance;
      }
    }
    if (!help) return base;

    let top = H;
    const matches = new Set();
    for (const ball of balls) {
      if (ball.speed > 1 || ball.plugin.merging) continue;
      top = Math.min(top, ball.position.y - ball.circleRadius);
      if (ball.plugin.level <= DROP_POOL && canPairFromAbove(ball)) {
        // 露在上方的王纸箱能接住所有候选球，不偏向任何普通等级。
        if (ball.plugin.level === BOX_LEVEL) return base;
        matches.add(ball.plugin.level);
      }
    }
    if (!matches.size || matches.size === DROP_POOL) return base;

    // 距危险线不到两颗最大投放球的直径时逐渐增加辅助。可配对等级平分增量。
    const diameter = 2 * LEVELS[DROP_POOL].r;
    const pressure = clamp((dangerY + 2 * diameter - top) / (1.75 * diameter), 0, 1);
    const bonus = 0.10 * help * pressure;
    if (!bonus) return base;
    return base.map((chance, index) => matches.has(index + 1)
      ? chance + bonus / matches.size
      : chance - bonus / (DROP_POOL - matches.size));
  }

  function randomDropLevel(chances = uniformDrops) {
    const draw = tuning.draw ? tuning.draw(chances) : Math.random();
    if (chances === uniformDrops) return 1 + Math.floor(draw * DROP_POOL);
    let total = 0;
    for (let i = 0; i < DROP_POOL; i++) {
      total += chances[i];
      if (draw < total) return i + 1;
    }
    return DROP_POOL;
  }

  function loadImages() {
    return Promise.all(LEVELS.map((level) => new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = level.file;
    })));
  }

  /* ---------------- 初始化 ---------------- */
  async function init() {
    syncSoundUI();
    syncBestUI();
    startBtn.disabled = true;
    startBtn.textContent = '加载中…';

    const images = await loadImages();
    sprites = images.map(makeBallSprite);
    const requestResize = () => { resizePending = true; };
    window.addEventListener('resize', requestResize);
    if (window.ResizeObserver) new window.ResizeObserver(requestResize).observe(canvas);

    initPhysics();
    bindUI();
    bindPointer();
    bindKeyboard();

    currentLevel = randomDropLevel();
    nextLevel = randomDropLevel();
    updateNextUI();

    startBtn.disabled = false;
    startBtn.textContent = '开始游戏';

    lastTime = performance.now();
    requestAnimationFrame(loop);
  }

  function initPhysics() {
    engine = Engine.create({
      positionIterations: 10,
      velocityIterations: 8,
      constraintIterations: 2,
      enableSleeping: true,
    });
    engine.gravity.y = 1.35;
    world = engine.world;

    const wallOpts = {
      isStatic: true,
      friction: 0.12,
      frictionStatic: 0.2,
      restitution: 0.06,
      slop: 0.02,
    };

    Composite.add(world, [
      Bodies.rectangle(WALL_INSET - WALL / 2, H / 2, WALL, H + 600, wallOpts),
      Bodies.rectangle(W - WALL_INSET + WALL / 2, H / 2, WALL, H + 600, wallOpts),
      Bodies.rectangle(W / 2, H - WALL_INSET + WALL / 2, W + WALL * 2, WALL, wallOpts),
    ]);

    Events.on(engine, 'collisionStart', onCollisionStart);
    Events.on(engine, 'collisionEnd', ({ pairs }) => {
      for (const { bodyA, bodyB } of pairs) {
        if (!bodyA.plugin.isBall || !bodyB.plugin.isBall) continue;
        const upper = bodyA.position.y < bodyB.position.y ? bodyA : bodyB;
        if (upper.isSleeping) Sleeping.set(upper, false);
      }
    });
    Events.on(engine, 'afterUpdate', () => {
      nudgeBalancedBalls();
      const merged = processMerges();
      containBalls();
      if (state !== 'playing') return;
      if (!merged) checkMissedDrops();
      // 合成所在的物理步只重置计时，下一步才开始累计。
      updateDanger(merged ? 0 : STEP);
    });
  }

  /* ---------------- 物理与合成 ---------------- */
  function createBall(x, y, level, angle = 0) {
    const cfg = LEVELS[level];
    const body = Bodies.circle(x, y, cfg.r, {
      restitution: 0.14,
      friction: 0.16,
      frictionStatic: 0.3,
      frictionAir: 0.0035,
      density: 0.0011,
      slop: 0.03,
      label: 'ball',
    }, 32);

    Body.setAngle(body, angle);
    body.plugin = {
      isBall: true,
      level,
      bornAt: engine.timing.timestamp,
      merging: false,
      previous: { x, y, angle },
    };

    Composite.add(world, body);
    balls.add(body);
    drawOrder = null;

    return body;
  }

  function onCollisionStart(event) {
    if (state !== 'playing') return;

    for (const pair of event.pairs) {
      const a = pair.bodyA;
      const b = pair.bodyB;
      // 只表现投出后第一次有分量的着地，避开沿墙滚动和球堆细小的挤压。
      const upper = a.position.y < b.position.y ? a : b;
      const lower = upper === a ? b : a;
      if (upper.plugin.inFlight && Math.abs(pair.collision.normal.y) > 0.55) {
        upper.plugin.inFlight = false;
        const speed = upper.velocity.y - lower.velocity.y;
        if (speed > 4 && !reduceMotion) {
          upper.plugin.landedAt = performance.now();
          upper.plugin.impact = Math.min(1, speed / 16);
        }
      }
      if (!a.plugin.isBall || !b.plugin.isBall) continue;
      if (a.plugin.merging || b.plugin.merging) continue;
      const level = mergeBaseLevel(a.plugin.level, b.plugin.level);
      if (level === null) continue;

      a.plugin.merging = true;
      b.plugin.merging = true;
      pendingMerges.push({ a, b, level });
    }
  }

  function nudgeBalancedBalls() {
    // 有第二个接触点（另一颗球或墙）时，保留稳定支撑。
    const singleContact = new Map();
    for (const pair of engine.pairs.list) {
      if (!pair.isActive) continue;
      for (const body of [pair.bodyA, pair.bodyB]) {
        if (balls.has(body)) singleContact.set(body, singleContact.has(body) ? null : pair);
      }
    }

    for (const [upper, pair] of singleContact) {
      if (!pair || upper.isSleeping || nudgedPairs.has(pair)) continue;
      const lower = pair.bodyA === upper ? pair.bodyB : pair.bodyA;
      if (!balls.has(lower) || upper.plugin.merging || lower.plugin.merging) continue;
      const dx = upper.position.x - lower.position.x;
      const dy = lower.position.y - upper.position.y;
      if (dy <= 0 || Math.abs(dx) > dy * BALANCE_SLOPE) continue;
      if (Math.hypot(upper.velocity.x - lower.velocity.x, upper.velocity.y - lower.velocity.y) > 1
          || Math.abs(lower.position.y - lower.plugin.previous.y) > 1) continue;

      const clearance = upper.circleRadius + 8;
      let direction = Math.sign(dx);
      if (upper.position.x < clearance) direction = 1;
      else if (upper.position.x > W - clearance) direction = -1;
      else if (Math.abs(dx) < 0.001) direction = Math.random() < 0.5 ? -1 : 1;
      const push = direction * ROLL_NUDGE;
      Sleeping.set(upper, false);
      Body.setVelocity(upper, { x: upper.velocity.x + push, y: upper.velocity.y });
      Body.setAngularVelocity(upper, upper.angularVelocity + push / upper.circleRadius);
      nudgedPairs.add(pair);
    }
  }

  function containBalls() {
    for (const body of balls) {
      const { x, y } = body.position;
      const r = body.circleRadius;
      const left = x < r - 1;
      const right = x > W - r + 1;
      const below = y > H - r + 1;
      if (!left && !right && !below) continue;

      const position = { x, y };
      const velocity = { ...body.velocity };
      if (left || right) {
        position.x = left ? r : W - r;
        velocity.x = left ? Math.max(0, velocity.x) : Math.min(0, velocity.x);
      }
      if (below) {
        position.y = H - r;
        velocity.y = Math.min(0, velocity.y);
      }
      Body.setPosition(body, position);
      Body.setVelocity(body, velocity);
    }
  }

  function removeBall(body) {
    // 唤醒被移除的支撑，确保 collisionEnd 能让上面的球重新下落。
    Sleeping.set(body, false);
    balls.delete(body);
    drawOrder = null;
    Composite.remove(world, body);
  }

  function checkMissedDrops() {
    // 每颗单独等它停稳。后续投放还在下落，不能让之前的空投一直续连。
    for (let i = pendingDrops.length - 1; i >= 0; i--) {
      const drop = pendingDrops[i];
      const body = drop.body;
      if (balls.has(body) && !body.isSleeping && body.speed > 0.15) {
        drop.stillMs = 0;
        continue;
      }
      drop.stillMs += STEP;
      if (drop.stillMs < 200) continue;
      pendingDrops.splice(i, 1);
      if (combo) {
        combo = 0;
        syncComboUI();
      }
    }
  }

  function matchDrop(a, b, mergedBody) {
    const inPair = drop => drop.body === a || drop.body === b;
    const first = pendingDrops.findIndex(inPair);
    if (first < 0) return false;
    pendingDrops.splice(first, 1);
    // 两次快投互相合成只抵一投，剩下的一投按原顺序跟踪新头像。
    const second = pendingDrops.find(inPair);
    if (second) {
      second.body = mergedBody;
      second.stillMs = 0;
    }
    return true;
  }

  function comboMultiplier() {
    return COMBO_MULTIPLIERS[Math.min(combo, COMBO_MULTIPLIERS.length) - 1];
  }

  function clearLevel(level) {
    const cfg = LEVELS[level];
    for (const body of balls) {
      if (body.plugin.level !== level) continue;
      const { x, y } = body.position;
      removeBall(body);
      rings.push({ x, y, r: cfg.r, maxR: cfg.r * 2.6, life: 1, color: cfg.color });
      burst(x, y, cfg.color, 12);
    }
  }

  function processMerges() {
    if (!pendingMerges.length) return false;

    const list = pendingMerges;
    pendingMerges = [];
    const previousCombo = combo;
    let indirectMerges = 0;
    let winBody = null;
    let reachedNine = false;

    for (const { a, b, level } of list) {
      if (!balls.has(a) || !balls.has(b)) continue;

      const x = (a.position.x + b.position.x) / 2;
      const y = (a.position.y + b.position.y) / 2;

      removeBall(a);
      removeBall(b);

      const newLevel = level + 1;
      roundPeak = Math.max(roundPeak, newLevel);
      const cfg = LEVELS[newLevel];
      const body = createBall(
        clamp(x, cfg.r + WALL_INSET, W - cfg.r - WALL_INSET),
        Math.min(y, H - cfg.r - WALL_INSET),
        newLevel,
        Math.abs(a.angularVelocity) >= Math.abs(b.angularVelocity) ? a.angle : b.angle
      );
      Body.setVelocity(body, {
        x: (a.velocity.x + b.velocity.x) / 2,
        y: (a.velocity.y + b.velocity.y) / 2,
      });
      Body.setAngularVelocity(body, (a.angularVelocity + b.angularVelocity) / 2);
      if (!reduceMotion) body.plugin.mergedAt = performance.now();

      combo++;
      mergeCount++;
      if (!matchDrop(a, b, body)) indirectMerges++;
      dangerMs = 0;
      const points = cfg.score * comboMultiplier();
      score += points;
      burst(x, y, cfg.color, 10 + newLevel * 2);
      rings.push({
        x, y,
        r: LEVELS[level].r * 0.85,
        maxR: cfg.r * 2,
        life: 1,
        color: cfg.color,
      });
      floaters.push({
        x, y: y - 8,
        text: '+' + points,
        life: 1,
        color: '#ffe08a',
        size: 20 + Math.min(newLevel, 8),
      });
      AudioFX.merge(newLevel, combo);
      if (combo >= 3) celebrateCombo(combo, x, y);

      if (newLevel === 9) reachedNine = true;
      if (newLevel === MAX_LEVEL && !winShown) winBody = body;
    }
    if (combo === previousCombo) return false;

    // 先匹配所有直接参与的投放，别处滚出的合成再按投放顺序抵扣。
    if (indirectMerges) pendingDrops.splice(0, indirectMerges);

    // 同一步的配对先全部结算，跨过的每一档都清一次，移除本身不算合成。
    for (let tier = Math.max(FIRST_CLEAR, previousCombo + 1); tier <= Math.min(LAST_CLEAR, combo); tier++) {
      clearLevel(tier - FIRST_CLEAR + 1);
    }
    syncScoreUI(true);
    syncComboUI();
    if (winBody) winGame(winBody);
    else if (reachedNine) celebrateNine();
    else if (combo >= 2) showCombo(combo);
    return true;
  }

  function updateDanger(ms) {
    let found = false;
    let aboveLine = false;
    const now = engine.timing.timestamp;

    for (const body of balls) {
      if (body.plugin.merging || body.position.y - body.circleRadius >= dangerY) continue;
      aboveLine = true;
      if (now - body.plugin.bornAt < 1500) continue;
      found = true;
      break;
    }

    if (found) {
      dangerActive = true;
      dangerMs += ms;
      if (dangerMs > dangerLimitMs()) gameOver();
    } else {
      dangerMs = Math.max(0, dangerMs - ms * 2);
      if (dangerActive && !aboveLine) {
        dangerActive = false;
        floaters.push({
          x: W / 2, y: dangerY + 68, text: '绝处逢生！',
          life: 1, color: '#a7ffdb', size: 34,
        });
        AudioFX.rescue();
      }
    }
  }

  /* ---------------- 流程控制 ---------------- */
  function startRound() {
    AudioFX.unlock();
    finishPreviousRound();
    clearField();
    clearEffects();

    score = 0;
    boxSkill = 'locked';
    combo = 0;
    mergeCount = 0;
    roundPeak = 0;
    highDrops = 0;
    aimedPairs = 0;
    pendingDrops.length = 0;
    syncComboUI();
    bestAtRoundStart = best;
    syncScoreUI();
    currentLevel = randomDropLevel();
    nextLevel = randomDropLevel();
    updateNextUI();
    targetX = W / 2;
    dropReadyAt = 0;
    resetInput();
    dangerMs = 0;
    dangerActive = false;
    winShown = false;
    shake = 0;

    clearTimeout(winRevealTimer);
    banner9.classList.remove('show');
    hideAllOverlays();

    state = 'playing';
    syncBoxUI();
    accumulator = 0;
    AudioFX.click();
  }

  function clearField() {
    for (const body of balls) Composite.remove(world, body);
    balls.clear();
    drawOrder = null;
    Engine.clear(engine);
    pendingMerges = [];
  }

  function clearEffects() {
    particles = [];
    rings = [];
    floaters = [];
    confetti = [];
  }

  function dropAt(worldX, buffer = true) {
    if (state !== 'playing') return;
    const now = performance.now();
    const aim = clampPreview(worldX);
    if (now < dropReadyAt) {
      // 只记住冷却末段最后一次主动投放。王纸箱须等就绪后亲自投出。
      if (buffer && boxSkill !== 'selected' && dropReadyAt - now <= DROP_BUFFER_MS) {
        queuedX = aim;
      }
      return;
    }

    const level = aimedLevel();
    const cfg = LEVELS[level];
    // 根据竖直路径的第一处碰撞抬高入场点，保留 1 个单位的间隙。
    const path = dropPath(aim, level);
    // 尚未腾出入场空间时保留一次操作，等出现空位再消耗手中球或技能。
    queuedX = path ? null : aim;
    if (!path) return;
    const { x, y, hit } = path;
    const startY = Math.min(SPAWN_Y, y - 1);
    const directPair = hit !== null && mergeBaseLevel(level, hit.plugin.level) !== null;
    if (roundPeak < 9 && GRACE_PER_HIGH_DROP_MS > 0) {
      if (directPair) {
        aimedPairs++;
      } else if (hit && highDrops < HIGH_DROP_LIMIT && hasLowerSlot(y, cfg.r)) {
        highDrops++;
      }
    }
    const chances = level === BOX_LEVEL ? null : dropChances(directPair);
    const dropped = createBall(x, startY, level);
    dropped.plugin.inFlight = true;
    pendingDrops.push({ body: dropped, stillMs: 0 });
    AudioFX.drop();
    rings.push({ x, y: Math.max(0, startY), r: cfg.r * 0.6, maxR: cfg.r * 1.5, life: 0.8, color: cfg.color });

    dropReadyAt = now + DROP_COOLDOWN_MS;
    if (level === BOX_LEVEL) {
      boxSkill = 'used';
      syncBoxUI();
      jokerEffect.hidden = false;
    } else {
      currentLevel = nextLevel;
      nextLevel = randomDropLevel(chances);
    }
    updateNextUI();
  }

  function gameOver() {
    if (state === 'over') return;

    resetInput();
    state = 'over';
    syncBoxUI();
    AudioFX.gameOver();
    shake = 12;
    clearTimeout(bannerTimer);
    banner9.classList.remove('show');

    const isNewBest = score > bestAtRoundStart && score > 0;
    finalScoreEl.textContent = String(score);
    newBestEl.hidden = !isNewBest;

    hideAllOverlays();
    overOverlay.classList.remove('hidden');
  }

  function celebrateNine() {
    AudioFX.win9();
    launchConfetti(70);
    shake = Math.max(shake, 8);

    banner9.classList.add('show');
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => banner9.classList.remove('show'), 4200);
  }

  function winGame(finalBody) {
    winShown = true;
    resetInput();
    state = 'paused';
    syncBoxUI();

    clearTimeout(bannerTimer);
    banner9.classList.remove('show');
    AudioFX.win10();
    launchConfetti(200);
    shake = 16;
    if (finalBody) {
      rings.push({
        x: finalBody.position.x,
        y: finalBody.position.y,
        r: finalBody.circleRadius * 0.7,
        maxR: finalBody.circleRadius * 2.6,
        life: 1,
        color: '#ffd166',
      });
    }

    clearTimeout(winRevealTimer);
    winRevealTimer = setTimeout(() => {
      if (state === 'paused' && winShown) {
        hideAllOverlays();
        winOverlay.classList.remove('hidden');
      }
    }, 800);
  }

  function continueAfterWin() {
    winOverlay.classList.add('hidden');
    if (state === 'paused') {
      rememberBallPoses();
      state = 'playing';
      syncBoxUI();
      accumulator = 0;
    }
  }

  function hideAllOverlays() {
    startOverlay.classList.add('hidden');
    overOverlay.classList.add('hidden');
    winOverlay.classList.add('hidden');
  }

  /* ---------------- UI ---------------- */
  function syncComboUI() {
    comboEl.textContent = combo ? combo + ' 连击 · ×' + comboMultiplier() : '连击不限时';
    comboEl.classList.toggle('active', combo >= 2);
    clearTargets.forEach((target, i) => {
      const tier = FIRST_CLEAR + i;
      target.classList.toggle('cleared', combo >= tier);
      target.classList.toggle('next', combo === tier - 1);
    });
  }

  function syncScoreUI(pop = false) {
    if (boxSkill === 'locked' && score >= BOX_SCORE) {
      boxSkill = 'ready';
      syncBoxUI();
    }
    scoreEl.textContent = String(score);

    if (score > best) {
      best = score;
      bestEl.textContent = String(best);
      store.set('dhz_best', String(best));
    }

    scoreEl.classList.toggle('pop', pop);
  }

  function syncBestUI() {
    bestEl.textContent = String(best);
  }

  function updateNextUI() {
    const cfg = LEVELS[boxSkill === 'selected' ? currentLevel : nextLevel];
    nextImg.src = cfg.file;
    nextImg.alt = '下一个：' + cfg.name;
    nextImg.title = '下一个：' + cfg.name;
  }

  function syncBoxUI() {
    const selected = boxSkill === 'selected';
    if (state !== 'playing' || boxSkill === 'locked') jokerEffect.hidden = true;
    boxButton.hidden = state !== 'playing' || (boxSkill !== 'ready' && !selected);
    boxButton.setAttribute('aria-pressed', String(selected));
    boxHint.textContent = selected ? '已选 · 点此取消' : '可合 1～5 级';
  }

  function toggleBox() {
    if (state !== 'playing' || (boxSkill !== 'ready' && boxSkill !== 'selected')) return;
    queuedX = null;
    boxSkill = boxSkill === 'ready' ? 'selected' : 'ready';
    syncBoxUI();
    updateNextUI();
    AudioFX.click();
  }

  function syncSoundUI() {
    const muted = AudioFX.isMuted();
    soundBtn.classList.toggle('muted', muted);
    soundBtn.setAttribute('aria-label', muted ? '开启音效' : '关闭音效');
    soundBtn.title = muted ? '开启音效' : '关闭音效';
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindUI() {
    scoreEl.addEventListener('animationend', () => scoreEl.classList.remove('pop'));
    window.addEventListener('blur', resetInput);
    document.addEventListener('visibilitychange', () => {
      resetInput();
      lastTime = performance.now();
    });
    startBtn.addEventListener('click', startRound);
    restartBtn.addEventListener('click', startRound);
    againBtn.addEventListener('click', startRound);
    winAgainBtn.addEventListener('click', startRound);
    continueBtn.addEventListener('click', continueAfterWin);
    boxButton.addEventListener('click', () => {
      toggleBox();
      boxButton.blur?.();
    });
    jokerEffect.addEventListener('animationend', event => {
      // 底色扫入的 ::before 也以容器为事件目标，不能提前收起台词。
      if (event.target === jokerEffect && !event.pseudoElement) jokerEffect.hidden = true;
    });

    soundBtn.addEventListener('click', () => {
      AudioFX.unlock();
      const muted = AudioFX.toggle();
      syncSoundUI();
      if (!muted) AudioFX.click();
    });
  }

  function resetInput() {
    heldArrows.clear();
    activePointer = null;
    queuedX = null;
  }

  function bindPointer() {
    const toWorldX = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      return ((clientX - rect.left) / rect.width) * W;
    };

    canvas.addEventListener('pointerdown', (event) => {
      if (state !== 'playing' || activePointer !== null || event.isPrimary === false || event.button > 0) return;
      AudioFX.unlock();
      resetInput();
      activePointer = event.pointerId;
      targetX = toWorldX(event.clientX);
      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(event.pointerId); } catch (e) { /* 忽略 */ }
      }
      event.preventDefault();
    });

    canvas.addEventListener('pointermove', (event) => {
      if (state !== 'playing') return;
      const hover = activePointer === null && !heldArrows.size && event.pointerType === 'mouse';
      if (!hover && event.pointerId !== activePointer) return;
      targetX = toWorldX(event.clientX);
    });

    canvas.addEventListener('pointerup', (event) => {
      if (event.pointerId !== activePointer) return;
      activePointer = null;
      if (state !== 'playing') return;
      targetX = toWorldX(event.clientX);
      dropAt(targetX);
      event.preventDefault();
    });

    const cancel = (event) => {
      if (event.pointerId === activePointer) activePointer = null;
    };
    canvas.addEventListener('pointercancel', cancel);
    canvas.addEventListener('lostpointercapture', cancel);
    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  function bindKeyboard() {
    window.addEventListener('keydown', (event) => {
      if (state !== 'playing' || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === 'w' || event.key === 'W') {
        if (!event.repeat) toggleBox();
      } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        if (event.repeat || activePointer !== null) return;
        queuedX = null;
        heldArrows.add(event.key);
        aimSpeed = 0.14;
        // 轻点立即微调，长按由动画帧接管，不等待系统重复按键。
        if (heldArrows.size === 1) {
          shiftAim(event.key === 'ArrowLeft' ? -8 : 8);
        }
      } else if (event.key === ' ' || event.key === 'Enter') {
        if (event.target === boxButton || activePointer !== null) return;
        event.preventDefault();
        dropAt(targetX, !event.repeat);
      }
    });
    window.addEventListener('keyup', (event) => heldArrows.delete(event.key));
  }

  function shiftAim(dx) {
    const x = clampPreview(targetX);
    targetX = clampPreview(x + dx);
  }

  function moveAim(dt) {
    if (heldArrows.size !== 1) return;
    const direction = heldArrows.has('ArrowLeft') ? -1 : 1;
    const nextSpeed = Math.min(0.58, aimSpeed + dt * 0.0024);
    const distance = (aimSpeed + nextSpeed) * dt / 2;
    aimSpeed = nextSpeed;
    shiftAim(direction * distance);
  }

  /* ---------------- 特效 ---------------- */
  function showCombo(count) {
    // 快速连锁只保留最新的连击数，给头像和瞄准线留出空间。
    floaters = floaters.filter(f => !f.combo);
    const label = count + ' 连击' + (count >= FIRST_CLEAR ? '！' : '');
    floaters.push({
      x: W / 2, y: dangerY + 160, life: 1, combo: true,
      text: label, size: Math.min(30 + count * 4, 58),
      color: count >= FIRST_CLEAR ? '#ffda62' : '#fff1bd',
    });
  }

  function celebrateCombo(count, x, y) {
    const tier = Math.min(count, LAST_CLEAR);
    shake = Math.max(shake, count > LAST_CLEAR ? 3 : (tier - 2) * 2);
    burst(x, y, '#ffd04d', 14);
    if (count >= FIRST_CLEAR && count <= LAST_CLEAR) {
      rings.push({ x, y, r: 48, maxR: W * 0.82, life: 1, color: '#ffd369' });
    }
    if (count === 5 || count === 6) {
      for (const side of [0.18, 0.82]) {
        const color = side < 0.5 ? '#ff6984' : '#64eaff';
        burst(W * side, H * 0.42, color, 30);
        burst(W * side, H * 0.42, '#ffda64', 12);
      }
    }
    if (count === 6) launchConfetti(80);
  }

  function burst(x, y, color, count) {
    for (let i = 0; i < count; i++) {
      const angle = Math.random() * TAU;
      const speed = 2 + Math.random() * 7;
      particles.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 2,
        life: 1,
        decay: 0.016 + Math.random() * 0.018,
        size: 2 + Math.random() * 4.5,
        color: Math.random() < 0.32 ? '#ffe8a8' : color,
      });
    }
  }

  function launchConfetti(count) {
    const colors = ['#ffd166', '#ef476f', '#06d6a0', '#4d9bff', '#ff9f1c', '#f15bb5', '#ffffff'];
    for (let i = 0; i < count; i++) {
      confetti.push({
        x: Math.random() * W,
        y: -30 - Math.random() * H * 0.5,
        vx: (Math.random() - 0.5) * 2.4,
        vy: 1.2 + Math.random() * 2.8,
        w: 4 + Math.random() * 7,
        h: 7 + Math.random() * 11,
        rot: Math.random() * TAU,
        vr: (Math.random() - 0.5) * 0.28,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 1,
      });
    }
  }

  function updateEffects(dt) {
    const k = Math.min(dt, 50) / STEP;
    const drag = Math.pow(0.994, k);
    const ringGrowth = 1 - Math.pow(0.84, k);

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= p.decay * k;
      p.x += p.vx * k;
      p.y += p.vy * k;
      p.vy += 0.24 * k;
      p.vx *= drag;
      if (p.life <= 0) particles.splice(i, 1);
    }

    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      r.r += (r.maxR - r.r) * ringGrowth;
      r.life -= 0.028 * k;
      if (r.life <= 0) rings.splice(i, 1);
    }

    for (let i = floaters.length - 1; i >= 0; i--) {
      const f = floaters[i];
      f.y -= 1.05 * k;
      f.life -= 0.014 * k;
      if (f.life <= 0) floaters.splice(i, 1);
    }

    for (let i = confetti.length - 1; i >= 0; i--) {
      const c = confetti[i];
      c.vy += 0.07 * k;
      c.x += c.vx * k;
      c.y += c.vy * k;
      c.rot += c.vr * k;
      if (c.y > H + 60) confetti.splice(i, 1);
    }

    shake *= Math.pow(0.86, k);
    if (shake < 0.3) shake = 0;
  }

  /* ---------------- 主循环 ---------------- */
  function rememberBallPoses() {
    for (const body of balls) {
      const previous = body.plugin.previous;
      previous.x = body.position.x;
      previous.y = body.position.y;
      previous.angle = body.angle;
    }
  }

  function loop(t) {
    requestAnimationFrame(loop);

    let dt = t - lastTime;
    lastTime = t;
    if (!Number.isFinite(dt) || dt < 0) dt = STEP;
    dt = Math.min(dt, 100);

    // 弹层下的特效播完后保留最后一帧，窗口尺寸改变时再绘制。
    if (state !== 'playing' && !resizePending && !shake && !particles.length
        && !rings.length && !floaters.length && !confetti.length) return;

    if (state === 'playing' && engine) {
      moveAim(dt);
      accumulator += dt;
      let steps = 0;
      while (accumulator >= STEP && steps < 5) {
        rememberBallPoses();
        Engine.update(engine, STEP);
        accumulator -= STEP;
        steps++;
        if (state !== 'playing') break;
      }
      if (steps >= 5) accumulator %= STEP;
    } else {
      accumulator = 0;
    }

    if (queuedX !== null && t >= dropReadyAt) dropAt(queuedX);
    updateEffects(dt);
    render(t);
  }

  /* ---------------- 渲染 ---------------- */
  function fitCanvas() {
    resizePending = false;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (background.width === w && background.height === h) return;
    canvas.width = background.width = w;
    canvas.height = background.height = h;
    ctx.setTransform(w / W, 0, 0, h / H, 0, 0);
    ctx.imageSmoothingQuality = 'medium';
    const table = background.getContext('2d', { alpha: false });
    table.setTransform(w / W, 0, 0, h / H, 0, 0);
    drawBackground(table);
  }

  function render(t) {
    if (resizePending) fitCanvas();
    ctx.drawImage(background, 0, 0, W, H);

    const aim = queuedX ?? clampPreview(targetX);
    // 冷却期间不计算下一颗的落点，避免预览跟着刚投出的球跳动。
    const showAim = state === 'playing' && t >= dropReadyAt;
    const path = showAim ? dropPath(aim, aimedLevel()) : null;
    const x = path?.x ?? aim;
    if (!dangerActive) drawDangerLine(t, x);

    // 震动随时间连续衰减，瞄准和警戒线始终留在原位。
    ctx.save();
    if (shake && !reduceMotion) {
      ctx.translate(Math.sin(t * 0.045) * shake * 0.3, Math.cos(t * 0.06) * shake * 0.4);
    }
    drawBalls(t);
    drawEffects();
    ctx.restore();

    if (dangerActive) drawDangerLine(t, x);
    if (showAim) drawAimGuide(t, x, path);
    else if (state === 'playing') drawCooldown(t, x);
  }

  function drawBackground(ctx) {
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, '#27664f');
    bg.addColorStop(0.45, '#1a4d3a');
    bg.addColorStop(1, '#0d2d23');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    const glow = ctx.createRadialGradient(W / 2, 70, 10, W / 2, 70, 540);
    glow.addColorStop(0, 'rgba(255,228,160,.14)');
    glow.addColorStop(1, 'rgba(255,228,160,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    // 细网格，营造桌布质感
    ctx.save();
    ctx.strokeStyle = 'rgba(255,235,180,.06)';
    ctx.lineWidth = 1;
    for (let y = 24; y < H; y += 48) {
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(W, y + 0.5);
      ctx.stroke();
    }
    for (let x = 24; x < W; x += 48) {
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, H);
      ctx.stroke();
    }
    ctx.restore();

    // 暗角
    const vignette = ctx.createRadialGradient(W / 2, H * 0.4, H * 0.18, W / 2, H * 0.46, H * 0.78);
    vignette.addColorStop(0, 'rgba(0,0,0,0)');
    vignette.addColorStop(1, 'rgba(0,0,0,.45)');
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, W, H);

    // 底部台边
    const floor = ctx.createLinearGradient(0, H - 30, 0, H);
    floor.addColorStop(0, 'rgba(0,0,0,0)');
    floor.addColorStop(1, 'rgba(0,0,0,.4)');
    ctx.fillStyle = floor;
    ctx.fillRect(0, H - 30, W, 30);
  }

  function drawDangerLine(t, aimX) {
    ctx.save();
    const progress = dangerActive ? Math.min(1, dangerMs / dangerLimitMs()) : 0;
    const lineColor = `rgb(255,${Math.round(190 - 124 * progress)},${Math.round(89 - 22 * progress)})`;
    ctx.setLineDash([10, 10]);
    ctx.lineDashOffset = -((t / 90) % 20);
    ctx.strokeStyle = dangerActive ? lineColor : 'rgba(255,213,120,.38)';
    ctx.lineWidth = dangerActive ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(10, dangerY);
    ctx.lineTo(W - 10, dangerY);
    ctx.stroke();

    ctx.setLineDash([]);
    if (progress > 0) {
      ctx.fillStyle = lineColor;
      ctx.fillRect(10, dangerY - 2, (W - 20) * progress, 4);
    }
    const left = aimX > W / 2;
    const label = dangerActive ? '压线！合成可重置' : '危险线';
    const x = left ? 12 : W - 12;
    ctx.fillStyle = dangerActive ? '#ffdbac' : 'rgba(255,228,160,.72)';
    ctx.font = '700 16px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = left ? 'left' : 'right';
    ctx.textBaseline = 'bottom';
    if (dangerActive) {
      ctx.lineWidth = 5;
      ctx.strokeStyle = '#562417';
      ctx.strokeText(label, x, dangerY - 6);
    }
    ctx.fillText(label, x, dangerY - 6);
    ctx.restore();
  }

  function drawCooldown(t, x) {
    const progress = clamp(1 - (dropReadyAt - t) / DROP_COOLDOWN_MS, 0, 1);
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(0,0,0,.25)';
    ctx.beginPath();
    ctx.moveTo(x - 28, 12);
    ctx.lineTo(x + 28, 12);
    ctx.stroke();
    ctx.strokeStyle = queuedX === null ? '#ffe2a3' : '#87ffdc';
    ctx.beginPath();
    ctx.moveTo(x - 28 * progress, 12);
    ctx.lineTo(x + 28 * progress, 12);
    ctx.stroke();
    ctx.restore();
  }

  function drawAimGuide(t, x, path) {
    const level = aimedLevel();
    const cfg = LEVELS[level];
    const y = path?.y ?? 0;
    // 上一颗还在下落时固定预览高度，只有球堆挡住入口时才抬高预览。
    const hit = path?.hit;
    const previewY = hit?.velocity.y > 1 ? SPAWN_Y : clamp(y - 1, cfg.r + 3, SPAWN_Y);
    const guideStart = previewY + cfg.r + 8;
    const aiming = activePointer !== null || heldArrows.size > 0;
    const showContact = aiming && y - cfg.r > guideStart + 8 && (!hit || hit.speed < 1);
    const guideEnd = showContact ? y - cfg.r - 6 : Math.min(H - 14, y + cfg.r);
    if (guideStart < guideEnd) {
      ctx.save();
      ctx.setLineDash([6, 11]);
      ctx.strokeStyle = aiming ? 'rgba(255,245,206,.60)' : 'rgba(255,255,255,.26)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, guideStart);
      ctx.lineTo(x, guideEnd);
      ctx.stroke();
      if (showContact) {
        ctx.setLineDash([]);
        ctx.fillStyle = cfg.color;
        ctx.beginPath();
        ctx.arc(x, y, cfg.r, 0, TAU);
        ctx.globalAlpha = 0.12;
        ctx.fill();
        ctx.globalAlpha = 0.85;
        ctx.stroke();
      }
      ctx.restore();
    }
    const reveal = reduceMotion || !dropReadyAt ? 1 : Math.min(1, (t - dropReadyAt) / 90);
    const radius = cfg.r * (1 - 0.1 * (1 - reveal) ** 2);
    drawBallImage(x, previewY, radius, level, t);
  }

  function drawBalls(t) {
    if (!drawOrder) drawOrder = Array.from(balls).sort((a, b) => a.plugin.level - b.plugin.level);
    const alpha = state === 'playing' ? accumulator / STEP : 1;
    for (const body of drawOrder) {
      const previous = body.plugin.previous;
      const x = previous.x + (body.position.x - previous.x) * alpha;
      const y = previous.y + (body.position.y - previous.y) * alpha;
      const angle = previous.angle + (body.angle - previous.angle) * alpha;
      // 只变形贴图，不改刚体。合成时轻弹，落地时保持底部贴住接触面。
      const { level, mergedAt, landedAt, impact } = body.plugin;
      let radius = body.circleRadius;
      let squash = 0;
      if (mergedAt !== undefined && t - mergedAt < 210) {
        const p = Math.max(0, (t - mergedAt) / 210);
        radius *= 1 - 0.14 * Math.cos(p * TAU) * (1 - p) ** 2;
      } else if (landedAt !== undefined && t - landedAt < 170) {
        const p = Math.max(0, (t - landedAt) / 170);
        squash = 0.10 * impact * Math.sin(p * TAU) * (1 - p) ** 2;
      }
      drawBallImage(x, y + radius * squash, radius, level, t, angle, squash);
    }
  }

  function drawBallImage(x, y, r, level, t, angle = 0, squash = 0) {
    ctx.save();
    ctx.translate(x, y);
    if (squash) ctx.scale(1 + squash * 0.7, 1 - squash);
    if (angle) ctx.rotate(angle);

    if (level === BOX_LEVEL || level >= 9) {
      ctx.shadowColor = LEVELS[level].color;
      ctx.shadowBlur = level === BOX_LEVEL
        ? 15 + Math.sin(t / 180) * 4
        : 22 + Math.sin(t / 260 + level) * 8;
    }
    ctx.drawImage(sprites[level], -r, -r, r * 2, r * 2);
    ctx.restore();
  }

  // 头像只裁圆一次，按两倍逻辑尺寸缓存，滚动时直接旋转整张贴图。
  function makeBallSprite(img, level) {
    const cfg = LEVELS[level];
    const r = cfg.r;
    const sprite = document.createElement('canvas');
    sprite.width = sprite.height = 4 * r;
    const ctx = sprite.getContext('2d');
    ctx.setTransform(2, 0, 0, 2, 2 * r, 2 * r);
    ctx.imageSmoothingQuality = 'high';

    // 等级色外圈
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fillStyle = cfg.color;
    ctx.fill();

    // 图片裁剪为圆形
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, r - 3, 0, TAU);
    ctx.clip();

    if (img && level === BOX_LEVEL) {
      // 保留原照片，用正方形取景框对准脸部，避免竖图被压扁。
      const side = img.naturalWidth * 0.7;
      ctx.drawImage(img, img.naturalWidth * 0.1, img.naturalHeight * 0.14,
        side, side, -r, -r, r * 2, r * 2);
    } else if (img) {
      ctx.drawImage(img, -r, -r, r * 2, r * 2);
    } else {
      ctx.fillStyle = cfg.color;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      ctx.font = `800 ${Math.max(14, r * 0.4)}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(cfg.name, 0, 0);
    }

    ctx.restore();

    // 外描边
    ctx.beginPath();
    ctx.arc(0, 0, r - 0.75, 0, TAU);
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    return sprite;
  }

  function drawEffects() {
    // 扩散圆环
    for (const ring of rings) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, ring.life) * 0.7;
      ctx.strokeStyle = ring.color;
      ctx.lineWidth = 3 + ring.life * 3;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, ring.r, 0, TAU);
      ctx.stroke();
      ctx.restore();
    }

    // 粒子
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const p of particles) {
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.size * p.life, 0, TAU);
      ctx.fill();
    }
    ctx.restore();

    // 飘分
    for (const f of floaters) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, f.life * 1.4));
      ctx.font = `900 ${f.size}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(60,25,0,.55)';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = f.color;
      ctx.fillText(f.text, f.x, f.y);
      ctx.restore();
    }

    // 彩纸
    for (const c of confetti) {
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.rot);
      ctx.globalAlpha = 0.92;
      ctx.fillStyle = c.color;
      ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h);
      ctx.restore();
    }
  }

  /* ---------------- 调试钩子（仅 ?debug=1 时启用） ---------------- */
  function setupDebug() {
    if (!debugMode) return;

    window.__suikaDebug = {
      width: W, height: H,
      radii: LEVELS.map(level => level.r),
      spawnY: SPAWN_Y,
      dropChances: () => {
        const hit = dropPath(targetX, currentLevel)?.hit;
        return dropChances(hit && mergeBaseLevel(currentLevel, hit.plugin.level) !== null).slice();
      },
      spawn(level, x = W / 2, y = 420) {
        return createBall(x, y, level).plugin.level;
      },
      mergePair(level, x = W / 2, y = 420) {
        const r = LEVELS[level].r;
        const gap = r - 10;
        createBall(x - gap, y, level);
        createBall(x + gap, y, level);
        return 'spawned pair lv' + level;
      },
      state() {
        return {
          state,
          score,
          combo,
          mergeCount,
          pendingDrops: pendingDrops.length,
          boxSkill,
          currentLevel,
          nextLevel,
          roundPeak,
          dangerY,
          highDrops,
          aimedPairs,
          queuedX,
          dropReadyAt,
          dangerLimitMs: dangerLimitMs(),
          difficulty: { ...difficulty },
          dangerMs,
          dangerActive,
          best,
          ballCount: balls.size,
          levels: Array.from(balls).map((b) => b.plugin.level),
          winShown,
        };
      },
      bodies() {
        return Array.from(balls).map((b) => ({
          level: b.plugin.level,
          x: +b.position.x.toFixed(1),
          y: +b.position.y.toFixed(1),
          vx: +b.velocity.x.toFixed(3),
          vy: +b.velocity.y.toFixed(3),
          speed: +b.speed.toFixed(3),
          angle: +b.angle.toFixed(3),
          angularVelocity: +b.angularVelocity.toFixed(3),
        }));
      },
      nine() { celebrateNine(); },
      win() { winGame(null); },
    };
  }

  /* ---------------- 启动 ---------------- */
  init().then(setupDebug).catch(() => {
    startBtn.disabled = false;
    startBtn.textContent = '开始游戏';
  });
})();
