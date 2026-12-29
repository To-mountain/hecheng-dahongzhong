// First games: node tests/balance.cjs 600 71001 original current
// Five games per visit: node tests/balance.cjs 80 93001 current --series
// Add --no-skill to ignore the wildcard or --vary-pace to vary the time between throws.
'use strict';
const assert = require('node:assert/strict');
const { availableParallelism } = require('node:os');
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { session, randomFrom, step, original } = require('./game-session.cjs');

function upper(dangerY, r6, r7, r8, r9) {
  const radii = original.radii.slice();
  radii.splice(6, 4, r6, r7, r8, r9);
  return { ...original, dangerY, radii };
}

const variants = {
  original, current: {},
  // Same geometry, with one change at a time for comparison.
  uniform: { rewardAim: false },
  fixed: { highDropGraceMs: 0 },
  line: { ...original, dangerY: 183 },
  wide: { ...original, width: 624 },
  smaller: { ...original, radii: original.radii.map(r => Math.round(r * 0.96)) },
  gentle: upper(188, 94, 106, 118, 130),
  largeC: upper(185, 94, 104, 114, 124),
  taper: upper(186, 93, 102, 111, 120),
  narrow: upper(198, 93, 101, 109, 117),
  testLimit: upper(186, 90, 96, 102, 108),
  spare: upper(186, 91, 99, 107, 115),
  flat: upper(186, 97, 104, 111, 118),
  tight: upper(198, 97, 103, 109, 115),
  slim: upper(192, 97, 102, 107, 112),
  step6: upper(192, 95, 101, 107, 113),
  step5: upper(198, 96, 101, 106, 111),
};
const modes = ['random', 'match', 'plan'];

// Approximate the first contact of a vertical drop from the visible board.
// The bot cannot inspect the next random draw, velocities or future collisions.
function contact(balls, x, radius, floor) {
  let y = floor - radius;
  let hit;
  for (const b of balls) {
    const dx = b.position.x - x;
    const span = b.circleRadius + radius;
    if (Math.abs(dx) >= span) continue;
    const top = b.position.y - Math.sqrt(span * span - dx * dx);
    if (top < y) {
      y = top;
      hit = b;
    }
  }
  return { x, y, hit };
}

// Check a center-line drop against the visible board for either a normal ball
// or the wildcard. A wildcard still on the board can receive any normal drop.
function directTargets(balls, level, radius, width, floor) {
  const edge = radius + 8;
  const targets = [];
  for (const ball of balls) {
    const other = ball.plugin.level;
    const compatible = level === 0 ? other >= 1 && other <= 5 : other === level || other === 0;
    if (!compatible) continue;
    const x = Math.min(width - edge, Math.max(edge, ball.position.x));
    const target = contact(balls, x, radius, floor);
    if (ball.position.y >= 0 && target.hit === ball) targets.push(target);
  }
  return targets;
}

function chooseDrop(s, state, mode, pick, skills) {
  const width = s.debug.width;
  const floor = s.debug.height - 3;
  const { currentLevel, nextLevel } = state;
  const ready = skills && (state.boxSkill === 'ready' || state.boxSkill === 'selected');
  const aim = pick();
  if (mode === 'random') {
    const edge = s.debug.radii[ready ? 0 : currentLevel] + 8;
    return { x: edge + aim * (width - 2 * edge), box: ready };
  }

  const balls = s.engine.world.bodies.filter(b => !b.isStatic);
  const radius = s.debug.radii[currentLevel];
  const left = radius + 8;
  const right = width - left;
  const randomX = left + aim * (right - left);
  const options = directTargets(balls, currentLevel, radius, width, floor);
  if (ready && !options.length) {
    const targets = directTargets(balls, 0, s.debug.radii[0], width, floor);
    if (mode === 'match' && targets.length) {
      const target = targets[Math.floor(pick() * targets.length)];
      return { x: target.x, box: true };
    }
    // A planner favors possible chains, then the highest upgrade available.
    let bestBoxX;
    let bestScore = 0;
    for (const { x, hit } of targets) {
      const level = hit.plugin.level;
      const chain = balls.some(other => other.plugin.level === level + 1 &&
        Math.hypot(other.position.x - x, other.position.y - hit.position.y) < 2.5 * other.circleRadius);
      const score = level + (chain ? 5 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestBoxX = x;
      }
    }
    if (bestBoxX !== undefined) return { x: bestBoxX, box: true };
  }
  if (mode === 'match') {
    // Aim at an exposed partner when possible, otherwise drop anywhere.
    const target = options[Math.floor(pick() * options.length)];
    return { x: target ? target.x : randomX, box: false };
  }

  // Also try oblique contacts, low gaps and the walls. Keep a path to the
  // preview's partner and prefer merges next to the next higher level.
  for (let i = 0; i <= 24; i++) {
    const target = contact(balls, left + (right - left) * i / 24, radius, floor);
    if (target.y >= 1 || target.hit?.plugin.level === currentLevel) options.push(target);
  }
  let best = -Infinity;
  let bestX = randomX;
  for (const { x, y, hit } of options) {
    const pair = hit?.plugin.level === currentLevel || hit?.plugin.level === 0;
    let score = y + (pair ? 1100 : 0);
    if (pair) score += 250 - Math.abs(hit.position.x - x);
    for (const b of balls) {
      const dx = Math.abs(b.position.x - x);
      const dy = b.position.y - y;
      if (b.plugin.level === nextLevel && dy > 0 && dx < radius + b.circleRadius && !pair) {
        score -= 120;
      }
      if (b.plugin.level === currentLevel + Number(pair)) {
        const distance = Math.hypot(dx, dy) - radius - b.circleRadius;
        score += Math.max(0, 160 - distance);
      }
    }
    score += pick() * 8;
    if (score > best) {
      bestX = x;
      best = score;
    }
  }
  return { x: bestX, box: false };
}

function play(s, task, seed) {
  const { mode, skills, varyPace } = task;
  const pick = randomFrom(Math.imul(seed ^ 0x7a31b849, 0x85ebca6b));
  const pace = randomFrom(Math.imul(seed ^ 0x2fc914d3, 0x27d4eb2d));
  const deadline = s.now + 300000;
  let state = s.debug.state();
  const { early, late } = state.difficulty;
  let drops = 0;
  let boxReady = false;
  let boxBeforeNine = false;
  // The optional pace check leaves the queue and aim random streams untouched.
  while (state.state === 'playing' && s.now < deadline) {
    if (state.boxSkill === 'ready') {
      assert.ok(state.score >= 10000 && !s.get('#boxSkill').hidden);
      boxReady = true;
    }
    const { x, box } = chooseDrop(s, state, mode, pick, skills);
    if (box !== (state.boxSkill === 'selected')) s.get('#boxSkill').fire('click');
    s.drop(x);
    // 40 physics ticks per decision by default, 32-48 ticks with varying pace.
    const frames = varyPace ? 8 + Math.floor(pace() * 5) : 10;
    for (let i = 0; i < frames; i++) s.advance(4 * step);
    // A blocked input may enter during the subsequent frames. Only a successful
    // drop starts a cooldown, even when the ball has already merged by now.
    const after = s.debug.state();
    if (after.dropReadyAt !== state.dropReadyAt) {
      drops++;
      if (box) {
        assert.equal(after.boxSkill, 'used');
        assert.equal(after.currentLevel, state.currentLevel);
        assert.equal(after.nextLevel, state.nextLevel);
        boxBeforeNine = state.roundPeak < 9;
      }
    }
    state = after;
  }
  return { peak: state.roundPeak, timeout: state.state === 'playing', drops, early, late,
    boxReady, boxUsed: state.boxSkill === 'used', boxBeforeNine };
}

async function run() {
  const args = process.argv.slice(2);
  const series = args.includes('--series') ? 5 : 1;
  const skills = !args.includes('--no-skill');
  const varyPace = args.includes('--vary-pace');
  const flags = new Set(['--series', '--paired', '--match', '--plan', '--no-skill', '--vary-pace']);
  const [roundsArg = '100', seedArg = '1', ...names] = args.filter(arg => !flags.has(arg));
  const rounds = Number(roundsArg);
  const first = Number(seedArg);
  assert.ok(Number.isSafeInteger(rounds) && rounds > 0 && Number.isSafeInteger(first));
  if (!names.length) names.push(...(series > 1 ? ['current'] : ['original', 'current']));
  const tasks = [];
  for (const name of names) {
    assert.ok(Object.hasOwn(variants, name), 'unknown variant ' + name);
    const tuning = variants[name];
    for (const mode of modes) {
      if (args.includes('--match') && mode !== 'match') continue;
      if (args.includes('--plan') && mode !== 'plan') continue;
      if (mode === 'random' && args.includes('--paired')) continue;
      tasks.push({ name, mode, tuning, skills, varyPace });
    }
  }
  const threads = Math.min(10, Math.max(1, availableParallelism() - 2), rounds);
  const start = Date.now();
  const workers = Array.from({ length: threads }, (_, id) => new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { id, threads, rounds, first, tasks, series } });
    worker.once('error', reject);
    worker.once('message', resolve);
    worker.once('exit', code => { if (code) reject(new Error('Worker exit ' + code)); });
  }));
  const parts = await Promise.all(workers);
  const rows = tasks.map(({ name, mode }, index) => {
    const samples = parts.flatMap(part => part[index]);
    const results = samples.filter(r => !r.timeout);
    const completed = results.length;
    const sum = metric => results.reduce((total, item) => total + metric(item), 0);
    const nine = sum(r => r.peak >= 9);
    const red = sum(r => r.peak === 10);
    return { name, mode, rounds: samples.length, nine, red, timeout: samples.length - completed,
      boxReady: sum(r => r.boxReady), boxUsed: sum(r => r.boxUsed), boxBeforeNine: sum(r => r.boxBeforeNine),
      withEarly: sum(r => r.early > 0), withLate: sum(r => r.late > 0 && r.peak >= 9),
      meanPeak: +(sum(r => r.peak) / completed).toFixed(3),
      meanDrops: +(sum(r => r.drops) / completed).toFixed(1) };
  });
  console.log(JSON.stringify({ first, series, skills, varyPace, seconds: (Date.now() - start) / 1000, rows }));
}

async function work() {
  const { id, threads, rounds, first, tasks, series } = workerData;
  const rows = [];
  for (const task of tasks) {
    const results = [];
    for (let i = id; i < rounds; i += threads) {
      let page, draw;
      for (let j = 0; j < series; j++) {
        // Each game starts a fresh stream, independent of the previous game's length.
        const seed = first + i * series + j;
        draw = randomFrom(Math.imul(seed, 0x9e3779b1));
        if (!page) {
          page = await session(task.mode, seed, '', { tuning: task.tuning, draw: () => draw() });
        } else {
          page.start(page.debug.state().winShown ? '#winAgainBtn' : '#againBtn');
        }
        const result = play(page, task, seed);
        results.push(result);
        if (result.timeout) break;
      }
    }
    rows.push(results);
  }
  parentPort.postMessage(rows);
}

(isMainThread ? run() : work()).catch(error => { console.error(error); process.exitCode = 1; });
