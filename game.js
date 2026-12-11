/* ============================================================
   合成大红中 —— 头像合成小游戏
   物理引擎：Matter.js  音效：Web Audio API（实时合成）
   ============================================================ */
/* global Matter */
(() => {
  'use strict';

  const { Engine, Bodies, Composite, Events, Body, Sleeping } = Matter;

  /* ---------------- 基础配置 ---------------- */
  const W = 600;
  const H = 840;
  const WALL = 80;
  const WALL_INSET = 3; // 给接触求解留出余量，避免静止球反复触发越界修正。
  const DANGER_Y = 198;      // 危险线
  const SPAWN_Y = 100;       // 投放高度
  const MAX_LEVEL = 10;
  const DROP_POOL = 5;       // 只会随机投放前 5 级
  const STEP = 1000 / 60;
  const TAU = Math.PI * 2;
  const BALANCE_SLOPE = Math.tan(6 * Math.PI / 180);
  const ROLL_NUDGE = 0.9; // 每个物理步的水平速度增量

  const LEVELS = [
    { file: 'assets/lv01.png', name: '叔叔',   r: 32,  color: '#79c7e3', score: 0 },
    { file: 'assets/lv02.png', name: '米雪锦', r: 42,  color: '#7fd6a5', score: 10 },
    { file: 'assets/lv03.png', name: '丁真',   r: 54,  color: '#ffd166', score: 20 },
    { file: 'assets/lv04.png', name: '网管',   r: 67,  color: '#f4a261', score: 30 },
    { file: 'assets/lv05.png', name: '为民',   r: 81,  color: '#e76f51', score: 50 },
    { file: 'assets/lv06.png', name: 'QS',     r: 97,  color: '#c98bb9', score: 80 },
    { file: 'assets/lv07.png', name: '伊利',   r: 115, color: '#9b7bff', score: 120 },
    { file: 'assets/lv08.png', name: '猴子',   r: 135, color: '#4d9bff', score: 170 },
    { file: 'assets/lv09.png', name: '亮号',   r: 157, color: '#ffb703', score: 240 },
    { file: 'assets/lv10.png', name: '红中',   r: 181, color: '#e63946', score: 360 },
  ];

  const $ = (sel) => document.querySelector(sel);

  const canvas = $('#game');
  const ctx = canvas.getContext('2d');
  const scoreEl = $('#score');
  const bestEl = $('#best');
  const nextImg = $('#nextImg');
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
      const { type = 'sine', gain = 0.18, when = 0, slideTo = 0, attack = 0.008 } = opts;
      try {
        const t0 = audioCtx.currentTime + when;
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0);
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
      merge(level) {
        const base = 280 + level * 42;
        tone(base, 0.16, { type: 'triangle', gain: 0.2, slideTo: base * 1.35 });
        tone(base * 2, 0.12, { type: 'sine', gain: 0.09, when: 0.02, slideTo: base * 2.2 });
        if (level >= 7) {
          tone(base * 2.6, 0.2, { type: 'sine', gain: 0.07, when: 0.04 });
        }
      },
      win9() {
        const seq = [523.25, 659.25, 783.99, 1046.5, 1318.51];
        seq.forEach((f, i) => tone(f, 0.3, { type: 'triangle', gain: 0.15, when: i * 0.09 }));
        tone(1046.5, 0.5, { type: 'sine', gain: 0.09, when: 0.5 });
        noise(0.04, 0.05, 6000, 0.02);
      },
      win10() {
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
  let images = [];

  let state = 'ready';            // ready | playing | paused | over
  let score = 0;
  let best = Number(store.get('dhz_best', '0')) || 0;
  let bestAtRoundStart = best;

  let currentLevel = 1;
  let nextLevel = 2;
  let previewX = W / 2;
  let aiming = false;
  let dropReadyAt = 0;

  const balls = new Set();
  const nudgedPairs = new WeakSet();
  let pendingMerges = [];
  let particles = [];
  let rings = [];
  let floaters = [];
  let confetti = [];

  let dangerMs = 0;
  let winShown = false;
  let shake = 0;
  let bannerTimer = 0;
  let winRevealTimer = 0;

  let lastTime = 0;
  let accumulator = 0;

  /* ---------------- 工具 ---------------- */
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

  function clampPreview(x, radius = LEVELS[currentLevel - 1].r) {
    return clamp(x, radius + 8, W - radius - 8);
  }

  function dropBlocked(x, radius) {
    for (const body of balls) {
      const dx = body.position.x - x;
      const dy = body.position.y - SPAWN_Y;
      if (dx * dx + dy * dy < (radius + body.circleRadius) ** 2) return true;
    }
    return false;
  }

  function randomDropLevel() {
    return 1 + Math.floor(Math.random() * DROP_POOL);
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

    images = await loadImages();

    initPhysics();
    bindUI();
    bindPointer();
    bindKeyboard();

    currentLevel = randomDropLevel();
    nextLevel = randomDropLevel();
    updateNextUI();
    previewX = clampPreview(W / 2);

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
      processMerges();
      containBalls();
    });
  }

  /* ---------------- 物理与合成 ---------------- */
  function createBall(x, y, level, angle = 0) {
    const cfg = LEVELS[level - 1];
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
      bornAt: performance.now(),
      merging: false,
      previous: { x, y, angle },
    };

    Composite.add(world, body);
    balls.add(body);

    return body;
  }

  function onCollisionStart(event) {
    if (state !== 'playing') return;

    for (const pair of event.pairs) {
      const a = pair.bodyA;
      const b = pair.bodyB;
      if (!a.plugin || !a.plugin.isBall || !b.plugin || !b.plugin.isBall) continue;
      if (a.plugin.level !== b.plugin.level) continue;
      if (a.plugin.level >= MAX_LEVEL) continue;
      if (a.plugin.merging || b.plugin.merging) continue;

      a.plugin.merging = true;
      b.plugin.merging = true;
      pendingMerges.push({ a, b });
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

  function processMerges() {
    if (!pendingMerges.length) return;

    const list = pendingMerges;
    pendingMerges = [];

    for (const { a, b } of list) {
      if (!balls.has(a) || !balls.has(b)) continue;

      const level = a.plugin.level;
      const x = (a.position.x + b.position.x) / 2;
      const y = (a.position.y + b.position.y) / 2;

      // 清除旧球的休眠计数，移除支撑点时才能收到 collisionEnd。
      Sleeping.set(a, false);
      Sleeping.set(b, false);
      balls.delete(a);
      balls.delete(b);
      Composite.remove(world, a);
      Composite.remove(world, b);

      const newLevel = level + 1;
      const cfg = LEVELS[newLevel - 1];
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

      addScore(cfg.score);
      burst(x, y, cfg.color, 10 + newLevel * 2);
      rings.push({
        x, y,
        r: LEVELS[level - 1].r * 0.85,
        maxR: cfg.r * 2,
        life: 1,
        color: cfg.color,
      });
      floaters.push({
        x, y: y - 8,
        text: '+' + cfg.score,
        life: 1,
        color: '#ffe08a',
        size: 20 + Math.min(newLevel, 8),
      });
      AudioFX.merge(newLevel);

      if (newLevel === 9) celebrateNine();
      if (newLevel === MAX_LEVEL && !winShown) winGame(body);
    }
  }

  function updateDanger(ms) {
    let found = false;
    const now = performance.now();

    for (const body of balls) {
      if (body.plugin.merging) continue;
      if (now - body.plugin.bornAt < 1500) continue; // 刚投下的不算
      if (body.position.y - body.circleRadius < DANGER_Y) {
        found = true;
        break;
      }
    }

    if (found) {
      dangerMs += ms;
      if (dangerMs > 1400) gameOver();
    } else {
      dangerMs = Math.max(0, dangerMs - ms * 2);
    }
  }

  /* ---------------- 流程控制 ---------------- */
  function startRound() {
    AudioFX.unlock();
    clearField();
    clearEffects();

    score = 0;
    bestAtRoundStart = best;
    syncScoreUI();
    currentLevel = randomDropLevel();
    nextLevel = randomDropLevel();
    updateNextUI();
    previewX = clampPreview(W / 2);
    dropReadyAt = 0;
    dangerMs = 0;
    winShown = false;
    shake = 0;

    clearTimeout(winRevealTimer);
    banner9.classList.remove('show');
    hideAllOverlays();

    state = 'playing';
    accumulator = 0;
    AudioFX.click();
  }

  function clearField() {
    for (const body of balls) Composite.remove(world, body);
    balls.clear();
    Engine.clear(engine);
    pendingMerges = [];
  }

  function clearEffects() {
    particles = [];
    rings = [];
    floaters = [];
    confetti = [];
  }

  function dropAt(worldX) {
    if (state !== 'playing') return;
    const now = performance.now();
    if (now < dropReadyAt) return;

    const cfg = LEVELS[currentLevel - 1];
    const x = clampPreview(worldX, cfg.r);

    if (dropBlocked(x, cfg.r)) return;
    createBall(x, SPAWN_Y, currentLevel);
    AudioFX.drop();
    rings.push({ x, y: SPAWN_Y, r: cfg.r * 0.6, maxR: cfg.r * 1.5, life: 0.8, color: cfg.color });

    dropReadyAt = now + 320;
    currentLevel = nextLevel;
    nextLevel = randomDropLevel();
    updateNextUI();
    previewX = clampPreview(previewX);
  }

  function gameOver() {
    if (state === 'over') return;

    state = 'over';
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
    state = 'paused';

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
      accumulator = 0;
    }
  }

  function hideAllOverlays() {
    startOverlay.classList.add('hidden');
    overOverlay.classList.add('hidden');
    winOverlay.classList.add('hidden');
  }

  /* ---------------- UI ---------------- */
  function addScore(points) {
    if (points <= 0) return;
    score += points;
    syncScoreUI(true);
  }

  function syncScoreUI(pop = false) {
    scoreEl.textContent = String(score);

    if (score > best) {
      best = score;
      bestEl.textContent = String(best);
      store.set('dhz_best', String(best));
    }

    if (pop) {
      scoreEl.classList.remove('pop');
      void scoreEl.offsetWidth;
      scoreEl.classList.add('pop');
    }
  }

  function syncBestUI() {
    bestEl.textContent = String(best);
  }

  function updateNextUI() {
    const cfg = LEVELS[nextLevel - 1];
    nextImg.src = cfg.file;
    nextImg.alt = '下一个：' + cfg.name;
    nextImg.title = '下一个：' + cfg.name;
  }

  function syncSoundUI() {
    const muted = AudioFX.isMuted();
    soundBtn.classList.toggle('muted', muted);
    soundBtn.setAttribute('aria-label', muted ? '开启音效' : '关闭音效');
    soundBtn.title = muted ? '开启音效' : '关闭音效';
  }

  /* ---------------- 事件绑定 ---------------- */
  function bindUI() {
    startBtn.addEventListener('click', startRound);
    restartBtn.addEventListener('click', startRound);
    againBtn.addEventListener('click', startRound);
    winAgainBtn.addEventListener('click', startRound);
    continueBtn.addEventListener('click', continueAfterWin);

    soundBtn.addEventListener('click', () => {
      AudioFX.unlock();
      const muted = AudioFX.toggle();
      syncSoundUI();
      if (!muted) AudioFX.click();
    });
  }

  function bindPointer() {
    const toWorldX = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      return ((clientX - rect.left) / rect.width) * W;
    };

    canvas.addEventListener('pointerdown', (event) => {
      if (state !== 'playing') return;
      AudioFX.unlock();
      aiming = true;
      previewX = clampPreview(toWorldX(event.clientX));
      if (canvas.setPointerCapture) {
        try { canvas.setPointerCapture(event.pointerId); } catch (e) { /* 忽略 */ }
      }
      event.preventDefault();
    });

    canvas.addEventListener('pointermove', (event) => {
      if (state !== 'playing') return;
      if (event.pointerType === 'mouse' || aiming) {
        previewX = clampPreview(toWorldX(event.clientX));
      }
    });

    const finish = (event) => {
      if (!aiming) return;
      aiming = false;
      if (state !== 'playing') return;
      previewX = clampPreview(toWorldX(event.clientX));
      dropAt(previewX);
      event.preventDefault();
    };

    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', () => { aiming = false; });

    canvas.addEventListener('contextmenu', (event) => event.preventDefault());
  }

  function bindKeyboard() {
    window.addEventListener('keydown', (event) => {
      if (state !== 'playing') return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const dir = event.key === 'ArrowLeft' ? -22 : 22;
        previewX = clampPreview(previewX + dir);
        event.preventDefault();
      } else if (event.key === ' ' || event.key === 'Enter') {
        dropAt(previewX);
        event.preventDefault();
      }
    });
  }

  /* ---------------- 特效 ---------------- */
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
    const k = Math.min(dt, 50) / 16.666;

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.life -= p.decay * k;
      p.x += p.vx * k;
      p.y += p.vy * k;
      p.vy += 0.24 * k;
      p.vx *= Math.pow(0.994, k);
      if (p.life <= 0) particles.splice(i, 1);
    }

    for (let i = rings.length - 1; i >= 0; i--) {
      const r = rings[i];
      r.r += (r.maxR - r.r) * 0.16 * k;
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

    if (state === 'playing' && engine) {
      accumulator += dt;
      let steps = 0;
      while (accumulator >= STEP && steps < 5) {
        rememberBallPoses();
        Engine.update(engine, STEP);
        accumulator -= STEP;
        steps++;
        if (state === 'playing') updateDanger(STEP);
        if (state !== 'playing') break;
      }
      if (steps >= 5) accumulator %= STEP;
    } else {
      accumulator = 0;
    }

    updateEffects(dt);
    render(t);
  }

  /* ---------------- 渲染 ---------------- */
  function fitCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
    }
  }

  function render(t) {
    fitCanvas();
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    ctx.clearRect(0, 0, W, H);

    drawBackground();

    ctx.save();
    if (shake > 0.3) {
      ctx.translate(
        (Math.random() * 2 - 1) * shake * 0.45,
        (Math.random() * 2 - 1) * shake * 0.45
      );
    }

    drawDangerLine(t);
    if (state === 'playing') drawAimGuide(t);
    drawBalls(t);
    drawEffects();

    ctx.restore();
  }

  function drawBackground() {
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

  function drawDangerLine(t) {
    ctx.save();
    ctx.setLineDash([10, 10]);
    ctx.lineDashOffset = -((t / 90) % 20);
    ctx.strokeStyle = 'rgba(255,213,120,.38)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(10, DANGER_Y);
    ctx.lineTo(W - 10, DANGER_Y);
    ctx.stroke();

    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(255,213,120,.5)';
    ctx.font = '600 11px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText('危险线', W - 12, DANGER_Y - 5);
    ctx.restore();
  }

  function drawAimGuide(t) {
    const cfg = LEVELS[currentLevel - 1];
    const x = clampPreview(previewX, cfg.r);

    ctx.save();
    ctx.setLineDash([6, 11]);
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, SPAWN_Y + cfg.r + 8);
    ctx.lineTo(x, H - 14);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    if (dropBlocked(x, cfg.r)) ctx.globalAlpha = 0.35;
    drawBallImage(x, SPAWN_Y, cfg.r, currentLevel, t);
    ctx.restore();
  }

  function drawBalls(t) {
    const sorted = Array.from(balls).sort((a, b) => a.plugin.level - b.plugin.level);
    const alpha = state === 'playing' ? accumulator / STEP : 1;
    for (const body of sorted) {
      const previous = body.plugin.previous;
      const x = previous.x + (body.position.x - previous.x) * alpha;
      const y = previous.y + (body.position.y - previous.y) * alpha;
      const angle = previous.angle + (body.angle - previous.angle) * alpha;
      drawBallImage(x, y, body.circleRadius, body.plugin.level, t, angle);
    }
  }

  function drawBallImage(x, y, r, level, t, angle = 0) {
    const cfg = LEVELS[level - 1];
    const img = images[level - 1];

    ctx.save();
    ctx.translate(x, y);
    if (angle) ctx.rotate(angle);

    // 9、10 级的金色/红色光晕
    if (level >= 9) {
      ctx.shadowColor = level === MAX_LEVEL ? 'rgba(255,70,60,.8)' : 'rgba(255,196,70,.8)';
      ctx.shadowBlur = 22 + Math.sin(t / 260 + level) * 8;
    }

    // 等级色外圈
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fillStyle = cfg.color;
    ctx.fill();

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;

    // 图片裁剪为圆形
    ctx.beginPath();
    ctx.arc(0, 0, r - 3, 0, TAU);
    ctx.clip();

    if (img) {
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
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.arc(0, 0, r - 0.75, 0, TAU);
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.restore();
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
    const params = new URLSearchParams(window.location.search);
    if (!params.has('debug')) return;

    window.__suikaDebug = {
      spawn(level, x = W / 2, y = 420) {
        return createBall(x, y, level).plugin.level;
      },
      mergePair(level, x = W / 2, y = 420) {
        const r = LEVELS[level - 1].r;
        const gap = r - 10;
        createBall(x - gap, y, level);
        createBall(x + gap, y, level);
        return 'spawned pair lv' + level;
      },
      state() {
        return {
          state,
          score,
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
