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
const original = {
  width: 600, height: 840, spawnY: 100, dangerY: 198,
  baseLimitMs: 1400, highDropGraceMs: 0, rewardAim: false,
  radii: [0, 32, 42, 54, 67, 81, 97, 115, 135, 157, 181],
};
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

async function session(label, seed, dropQueue = '', options = {}) {
  // Use the real page initialization, inputs, animation loop and vendored solver.
  // Only the browser surfaces and wall clock are replaced.
  const { tuning, draw, totals } = options;
  const width = tuning?.width ?? 600;
  const height = tuning?.height ?? 1000;
  const canvas = element();
  const ctx = {};
  for (const name of ['save', 'restore', 'setTransform', 'clearRect', 'fillRect', 'strokeRect',
    'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'clip', 'rotate', 'translate', 'scale',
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
  win.__suikaTuning = { ...tuning };
  const math = Object.create(Math);
  math.random = randomFrom(seed);
  let now = 0, frame, engine;
  const Engine = { ...Matter.Engine, create(opts) { return engine = Matter.Engine.create(opts); } };
  class Image { set src(file) { this.file = file; this.onload(); } }
  const document = {
    ...element(),
    querySelector: get,
    createElement(name) {
      assert.equal(name, 'canvas');
      // Keep the original image identity on each pre-rendered sprite.
      const surface = {};
      const context = { ...ctx, drawImage(image) { surface.file = image.file; } };
      surface.getContext = () => context;
      return surface;
    },
  };
  boot({ ...Matter, Engine }, win, document, Image, math, { now: () => now },
    (cb) => { frame = cb; }, { getItem: () => null, setItem: noop }, noop, noop);
  await new Promise(setImmediate);
  const debug = win.__suikaDebug;
  assert.ok(debug, 'game initialization');
  // A throw may enter on a later physics frame. Only consume a recorded level
  // when the game actually draws, independently of animation randomness.
  let drawn = 0;
  win.__suikaTuning.draw = chances => {
    if (drawn >= dropQueue.length) return draw ? draw() : math.random();
    const level = Number(dropQueue[drawn++]);
    const lower = chances.slice(0, level - 1).reduce((sum, p) => sum + p, 0);
    return lower + chances[level - 1] / 2;
  };
  function start(button = '#startBtn') {
    get(button).fire('click');
  }
  start();

  // Registered after the game's own afterUpdate handler: inspect every completed
  // physics step, including intermediate steps in a long frame and the winning step.
  let ticks = 0;
  if (totals) Matter.Events.on(engine, 'afterUpdate', () => {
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
    debug, get, ctx, win, document, engine, start,
    get now() { return now; },
    advance(dt = step) { now += dt; frame(now); },
    spawn(level, x, y) {
      debug.spawn(level, x, y);
      return engine.world.bodies.at(-1);
    },
    drop(x, pointerType = 'mouse') {
      const event = { clientX: x, pointerType, pointerId: 1 };
      canvas.fire('pointerdown', event);
      canvas.fire('pointerup', event);
    },
  };
}

module.exports = { session, randomFrom, step, original };
