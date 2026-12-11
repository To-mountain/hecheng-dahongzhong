// Run with: node tests/physics-stress.cjs
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { compileFunction } = require('node:vm');
const Matter = require('../vendor/matter.min.js');

const source = fs.readFileSync(path.join(__dirname, '../game.js'), 'utf8');
const boot = compileFunction(source, [
  'Matter', 'window', 'document', 'Image', 'Math', 'performance',
  'requestAnimationFrame', 'localStorage', 'setTimeout', 'clearTimeout',
]);
const step = 1000 / 60;
const width = 600, height = 840;
const radii = [0, 32, 42, 54, 67, 81, 97, 115, 135, 157, 181];
const points = [0, 0, 10, 20, 30, 50, 80, 120, 170, 240, 360];
const totals = { rounds: 0, attempts: 0, drops: 0, merges: 0, gameOvers: 0, steps: 0, maxPenetration: 0 };
const noop = () => {};

function randomFrom(seed) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function element() {
  const listeners = new Map();
  return {
    classList: { add: noop, remove: noop, toggle: noop },
    setAttribute: noop,
    addEventListener: (name, handler) => listeners.set(name, handler),
    fire: (name, data = {}) => listeners.get(name)({ preventDefault: noop, ...data }),
  };
}

async function session(label, seed, dropQueue = '') {
  // Use the real page initialization, inputs, animation loop and vendored solver.
  // Only the browser surfaces and wall clock are replaced.
  const canvas = element();
  const ctx = {};
  for (const name of ['save', 'restore', 'setTransform', 'clearRect', 'fillRect', 'strokeRect',
    'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'clip', 'rotate', 'translate',
    'drawImage', 'setLineDash', 'fillText', 'strokeText']) ctx[name] = noop;
  const gradient = { addColorStop: noop };
  ctx.createLinearGradient = ctx.createRadialGradient = () => gradient;
  canvas.getContext = () => ctx;
  canvas.getBoundingClientRect = () => ({ left: 0, width });
  canvas.clientWidth = width;
  canvas.clientHeight = height;
  const elements = new Map([['#game', canvas]]);
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const win = Object.assign(element(), { location: { search: '?debug=1' } });
  const math = Object.create(Math);
  math.random = randomFrom(seed);
  let now = 0, frame, engine;
  const Engine = { ...Matter.Engine, create(opts) { return engine = Matter.Engine.create(opts); } };
  class Image { set src(file) { this.file = file; this.onload(); } }
  boot({ ...Matter, Engine }, win, { querySelector: get }, Image, math, { now: () => now },
    (cb) => { frame = cb; }, { getItem: () => null, setItem: noop }, noop, noop);
  await new Promise(setImmediate);
  const debug = win.__suikaDebug;
  assert.ok(debug, 'game initialization');
  // Replay the captured level queue only while start/drop inputs draw a new level.
  // A rejected input consumes no random draw and keeps the same ball available.
  let drawn = 0;
  const random = math.random;
  function input(action) {
    math.random = () => drawn < dropQueue.length ? (Number(dropQueue[drawn++]) - 0.5) / 5 : random();
    action();
    math.random = random;
  }
  input(() => get('#startBtn').fire('click'));

  // Registered after the game's own afterUpdate handler: inspect every completed
  // physics step, including intermediate steps in a long frame and the winning step.
  let ticks = 0;
  Matter.Events.on(engine, 'afterUpdate', () => {
    ticks++;
    totals.steps++;
    for (const b of engine.world.bodies) {
      if (b.isStatic) continue;
      const { x, y } = b.position;
      const r = b.circleRadius;
      const penetration = Math.max(r - x, x + r - width, y + r - height, 0);
      if (!Number.isFinite(x + y + b.angle + b.velocity.x + b.velocity.y + b.angularVelocity)
          || penetration > 1) {
        assert.fail(`${label}, seed ${seed}, step ${ticks}, level ${b.plugin.level}, (${x}, ${y}), penetration ${penetration}`);
      }
      totals.maxPenetration = Math.max(totals.maxPenetration, penetration);
    }
  });
  return {
    debug, get, ctx, win, engine,
    get now() { return now; },
    advance(dt = step) { now += dt; frame(now); },
    spawn(level, x, y) {
      debug.spawn(level, x, y);
      return engine.world.bodies.at(-1);
    },
    drop(x, pointerType = 'mouse') {
      const event = { clientX: x, pointerType, pointerId: 1 };
      canvas.fire('pointerdown', event);
      input(() => canvas.fire('pointerup', event));
    },
  };
}

async function play(mode, seed, queue = '') {
  const s = await session(mode, seed, queue);
  const pick = randomFrom(seed * 33);
  const hz = [30, 60, 120][seed % 3];
  let next = 0, frame = 0, attempts = 0, drops = 0;
  while (s.now < 90000 && s.debug.state().state === 'playing') {
    if (s.now >= next) {
      if (queue && attempts >= queue.length) {
        for (let i = 0; i < 180; i++) s.advance();
        break;
      }
      let x;
      switch (mode) {
        case 'left': x = 0; break;
        case 'right': x = width; break;
        case 'alternating': x = attempts % 2 ? width : 0; break;
        case 'crowded': x = width / 2 + (pick() - 0.5) * 75; break;
        case 'random': x = pick() * width; break;
      }
      const count = s.engine.world.bodies.length;
      s.drop(x);
      if (s.engine.world.bodies.length > count) {
        if (queue) assert.equal(s.engine.world.bodies.at(-1).plugin.level, Number(queue[drops]));
        drops++;
      }
      next = s.now + 321;
      attempts++;
    }
    frame++;
    s.advance(seed % 4 === 0 && frame % 55 === 0 ? 90 : 1000 / hz);
  }
  const end = s.debug.state();
  assert.ok(drops >= 3, `${mode}/${seed}: too few successful drops`);
  if (!queue) {
    totals.rounds++;
    totals.attempts += attempts;
    totals.drops += drops;
    totals.merges += drops - end.ballCount;
    totals.gameOvers += Number(end.state === 'over');
  }
}

async function floorMerges() {
  for (const dir of [1, -1]) {
    for (let lv = 1; lv <= 9; lv++) {
      for (let repeat = 0; repeat < 8; repeat++) {
        const s = await session('floor ' + dir, 1000 + lv * 10 + repeat);
        const r = radii[lv], x = dir === 1 ? r + 0.1 : width - r - 0.1;
        const dx = Math.min(2 * r + 1, width - 2 * r - 0.2);
        const dy = Math.sqrt(Math.max(0, (2 * r + 1) ** 2 - dx ** 2));
        const y = height - r - 0.1;
        s.spawn(lv, x, y);
        const b = s.spawn(lv, x + dx * dir, y - dy);
        Matter.Body.setVelocity(b, { x: -dir * (0.4 + repeat * 0.4), y: 0 });
        for (let i = 0; i < 180; i++) s.advance();
        const end = s.debug.state();
        assert.deepEqual(end.levels, [lv + 1]);
        assert.equal(end.score, points[lv + 1]);
        if (lv === 9) {
          assert.equal(end.state, 'paused');
          const before = s.debug.bodies();
          s.advance(90);
          assert.deepEqual(s.debug.bodies(), before);
          s.get('#continueBtn').fire('click');
          s.advance();
          assert.equal(s.debug.state().state, 'playing');
          assert.equal(s.debug.state().score, end.score);
        }
      }
    }
  }
}

async function inputAndMotion() {
  const s = await session('blocked input', 1);
  s.spawn(1, 300, 100);
  const next = s.get('#nextImg').src;
  let preview;
  s.ctx.drawImage = img => { preview ??= { file: img.file, alpha: s.ctx.globalAlpha }; };
  s.advance(1);
  assert.equal(preview.alpha, 0.35);
  const current = preview.file;
  s.drop(300);
  s.drop(300, 'touch');
  s.win.fire('keydown', { key: 'Enter' });
  assert.equal(s.debug.state().ballCount, 1);
  assert.equal(s.get('#nextImg').src, next);
  s.drop(550, 'touch');
  assert.equal(s.debug.state().ballCount, 2);
  assert.equal(s.engine.world.bodies.at(-1).plugin.level, Number(current.match(/lv(\d+)/)[1]));
  s.drop(40);
  assert.equal(s.debug.state().ballCount, 2, 'successful drops start the cooldown');
  s.advance(330);
  s.win.fire('keydown', { key: 'ArrowLeft' });
  s.drop(40);
  assert.equal(s.debug.state().ballCount, 3);

  const merge = await session('moving merge', 7);
  const a = merge.spawn(1, 250, 400), b = merge.spawn(1, 313, 400);
  for (const ball of [a, b]) {
    Matter.Body.setVelocity(ball, { x: 3, y: 2 });
    Matter.Body.setAngularVelocity(ball, 0.04);
  }
  merge.advance();
  const result = merge.engine.world.bodies.at(-1);
  assert.equal(result.plugin.level, 2);
  assert.ok(Math.abs(result.velocity.x - (a.velocity.x + b.velocity.x) / 2) < 1e-9);
  assert.ok(Math.abs(result.velocity.y - (a.velocity.y + b.velocity.y) / 2) < 1e-9);
  assert.ok(Math.abs(result.angularVelocity - (a.angularVelocity + b.angularVelocity) / 2) < 1e-9);

  const anim = await session('interpolation', 1);
  const ball = anim.spawn(1, 300, 400);
  Matter.Body.setAngle(ball, 3.2);
  Matter.Body.setAngularVelocity(ball, 0.1);
  let y, angle;
  anim.ctx.translate = (x, value) => { y = value; };
  anim.ctx.rotate = value => { angle = value; };
  const poses = [];
  anim.ctx.drawImage = () => poses.push({ y, angle });
  anim.advance();
  anim.advance(step / 2);
  const halfway = poses.at(-1);
  assert.ok(Math.abs(halfway.y - (400 + ball.position.y) / 2) < 1e-8);
  assert.ok(Math.abs(halfway.angle - (3.2 + ball.angle) / 2) < 1e-8);
}

async function boundaryVelocities() {
  // Inject beyond the thick wall so this exercises containment independently of Matter's solver.
  for (const [x, y, vx, vy] of [[-150, 435, -3, 2], [750, 435, -3, 2], [400, 1000, 2, 3], [400, 1000, 2, -3]]) {
    const s = await session('hard boundary', 5);
    const ball = s.spawn(1, x, y);
    Matter.Body.setVelocity(ball, { x: vx, y: vy });
    s.advance();
    if (x < 0 || x > width) {
      assert.equal(ball.position.x, x < 0 ? ball.circleRadius : width - ball.circleRadius);
      assert.ok(x < 0 ? ball.velocity.x === 0 : ball.velocity.x < -2);
      assert.ok(ball.velocity.y > 1);
    } else {
      assert.equal(ball.position.y, height - ball.circleRadius);
      assert.ok(vy > 0 ? ball.velocity.y === 0 : ball.velocity.y < -2);
      assert.ok(ball.velocity.x > 1);
    }
  }
}

async function supports() {
  const cases = [[2, 5, -2], [2, 5, 2]];
  for (let top = 1; top <= 10; top++) {
    for (let bottom = 1; bottom <= 10; bottom++) {
      if (top !== bottom || top === 10) cases.push([top, bottom, 0]);
    }
  }
  let slowest = 0;
  for (const [top, bottom, offset] of cases) {
    const s = await session('single support', 19);
    const lower = s.spawn(bottom, 300, height - radii[bottom]);
    const upper = s.spawn(top, 300 + offset, height - 2 * radii[bottom] - radii[top] - 8);
    let contactStep, rollStep;
    for (let i = 0; i < 150; i++) {
      s.advance();
      if (contactStep === undefined && Matter.Query.collides(upper, [lower]).length) contactStep = i;
      const dx = upper.position.x - lower.position.x;
      if (Math.abs(dx) > (radii[top] + radii[bottom]) / 2) {
        if (offset) assert.equal(Math.sign(dx), Math.sign(offset));
        rollStep = i;
        break;
      }
    }
    const elapsed = rollStep - contactStep;
    assert.ok(elapsed >= 0 && elapsed <= 120, `roll time for ${top} on ${bottom}: ${elapsed} steps`);
    if (!offset) slowest = Math.max(slowest, elapsed);
  }
  console.log('91 centered combinations passed; slowest roll in seconds:', (slowest / 60).toFixed(2));
  for (const pocket of ['two balls', 'wall and ball']) {
    const s = await session(pocket, 9);
    s.spawn(9, 157, 683);
    s.spawn(8, 465, 705);
    const upper = pocket === 'two balls' ? s.spawn(2, 325, 490) : s.spawn(1, 32, 485);
    for (let i = 0; i < 450; i++) s.advance();
    // The detector skips pairs of sleeping bodies. Check their actual shapes.
    const contacts = Matter.Query.collides(upper, s.engine.world.bodies.filter(b => b !== upper));
    assert.equal(contacts.length, 2, pocket + ' must be supported on both sides');
    assert.equal(contacts.some(p => p.bodyA.isStatic || p.bodyB.isStatic), pocket === 'wall and ball');
    const { x, y } = upper.position;
    for (let i = 0; i < 120; i++) {
      s.advance();
      assert.ok(Math.hypot(upper.position.x - x, upper.position.y - y) < 1, pocket + ' drift');
    }
  }
}

async function densePiles() {
  for (const seed of [18, 20, 22, 25, 40]) {
    const choose = randomFrom(seed);
    let queue = '';
    for (let i = 0; i < 120; i++) queue += 1 + Math.floor(choose() * 3);
    const s = await session('dense pile', seed, queue);
    for (let i = 0; i < 75; i++) {
      s.drop(35 + (i % 7) * 87 + (choose() - 0.5) * 20);
      for (let j = 0; j < 23; j++) s.advance();
      if (s.debug.state().ballCount >= 25) break;
    }
    for (let i = 0; i < 550; i++) s.advance();
    const pile = s.engine.world.bodies.filter(b => !b.isStatic);
    assert.ok(pile.length >= 18, 'dense fixture needs at least 18 balls');
    const poses = pile.map(b => ({ ...b.position, angle: b.angle }));
    for (let i = 0; i < 180; i++) {
      s.advance();
      assert.equal(s.debug.state().state, 'playing');
      assert.equal(s.debug.state().ballCount, pile.length);
      pile.forEach((b, j) => {
        const { x, y, angle } = poses[j];
        assert.ok(Math.hypot(b.position.x - x, b.position.y - y) < 0.1, `pile ${seed}: position jitter`);
        assert.ok(b.circleRadius * Math.abs(b.angle - angle) < 0.1, `pile ${seed}: rotation jitter`);
      });
    }
  }
}

async function wakeAfterContactChanges() {
  const s = await session('changing supports', 27);
  const base = s.spawn(6, 100, 740);
  const upper = s.spawn(1, 35, 590);
  const far = s.spawn(2, 545, 790);
  for (let i = 0; i < 420; i++) s.advance();
  assert.ok(upper.isSleeping && far.isSleeping);
  assert.equal(Matter.Query.collides(upper, [base]).length, 1);

  const startY = upper.position.y;
  const partner = s.spawn(6, base.position.x + 193, base.position.y);
  Matter.Body.setVelocity(partner, { x: -0.1, y: 0 });
  for (let i = 0; i < 100; i++) {
    s.advance();
    assert.ok(far.isSleeping, 'distant merge woke a resting ball');
  }
  assert.equal(s.debug.state().score, points[7]);
  assert.ok(upper.position.y > startY + 100, 'sleeping ball hung above removed support');

  const startX = far.position.x;
  s.spawn(1, startX - 25, far.position.y - 180);
  for (let i = 0; i < 90; i++) s.advance();
  assert.ok(Math.abs(far.position.x - startX) > 1, 'impact failed to move the sleeping ball');

  s.get('#restartBtn').fire('click');
  assert.equal(s.engine.pairs.list.length, 0);
  s.drop(300);
  for (let i = 0; i < 120; i++) s.advance();
  assert.equal(s.debug.state().ballCount, 1);
  assert.ok(s.debug.bodies()[0].y > 740, 'fresh round must still collide with the floor');
}

(async () => {
  // Captured from the two original escaping rounds, in drop order.
  await play('alternating', 38, '2411344125452234341313232413311532351312445543443131434435535155');
  await play('right', 40, '25132515153143544455312422432242411311534215333525543235113');
  await boundaryVelocities();
  await inputAndMotion();
  await supports();
  await densePiles();
  await wakeAfterContactChanges();
  await floorMerges();
  console.log('Passed known seeds 38/40, input, interpolation, rolling, supports, and 144 floor merges.');
  for (const mode of ['left', 'right', 'alternating', 'random', 'crowded']) {
    for (let seed = 1; seed <= 40; seed++) await play(mode, seed);
  }
  assert.ok(totals.gameOvers > 0, 'danger line never ended a round');
  console.log(totals);
})().catch(error => { console.error(error); process.exitCode = 1; });
