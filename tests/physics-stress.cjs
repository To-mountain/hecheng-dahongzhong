// Run with: node tests/physics-stress.cjs
'use strict';
const assert = require('node:assert/strict');
const Matter = require('../vendor/matter.min.js');
const { session: openSession, randomFrom, step, original } = require('./game-session.cjs');
const tuning = process.argv.includes('--original') ? original : {};
const width = 600, height = tuning.height ?? 1000;
const warningLine = tuning.dangerY ?? 180;
const baseLimitMs = tuning === original ? 1400 : 1200;
let radii;
const points = [0, 0, 10, 20, 30, 50, 80, 120, 170, 240, 360];
const totals = { rounds: 0, attempts: 0, drops: 0, merges: 0, gameOvers: 0, steps: 0, maxPenetration: 0 };

function session(label, seed, queue) {
  return openSession(label, seed, queue, { tuning, totals });
}

async function play(mode, seed, queue = '') {
  const s = await session(mode, seed, queue);
  const pick = randomFrom(seed * 33);
  const hz = [30, 60, 120][seed % 3];
  let next = 0, frame = 0, attempts = 0, drops = 0;
  let lastReadyAt = 0;
  // Check at input time and after a queued drop gets its first clear frame.
  function checkDrop() {
    const { dropReadyAt } = s.debug.state();
    if (dropReadyAt === lastReadyAt) return;
    lastReadyAt = dropReadyAt;
    if (queue) assert.equal(s.engine.world.bodies.at(-1).plugin.level, Number(queue[drops]));
    drops++;
  }
  while (s.now < 90000 && s.debug.state().state === 'playing') {
    if (s.now >= next) {
      if (queue && attempts >= queue.length) {
        for (let i = 0; i < 180; i++) {
          s.advance();
          checkDrop();
        }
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
      s.drop(x);
      checkDrop();
      next = s.now + 321;
      attempts++;
    }
    frame++;
    s.advance(seed % 4 === 0 && frame % 55 === 0 ? 90 : 1000 / hz);
    checkDrop();
  }
  const end = s.debug.state();
  assert.ok(drops >= 3, `${mode}/${seed}: too few successful drops`);
  if (!queue) {
    totals.rounds++;
    totals.attempts += attempts;
    totals.drops += drops;
    totals.merges += end.mergeCount; // Cleared balls no longer count as merges.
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

async function steadyDropPreview() {
  // With the pointer still, a fresh throw must not deflect the next preview.
  for (const hz of [30, 60, 120]) {
    for (const queue of ['541', '112']) {
      const s = await session('steady preview', 7, queue);
      const frames = [];
      let pose;
      s.ctx.translate = (x, y) => { pose = { x, y }; };
      s.ctx.drawImage = img => {
        if (img.file) frames.push({ ...pose, file: img.file });
      };
      s.drop(300, 'touch');
      const readyAt = s.debug.state().dropReadyAt;
      assert.equal(readyAt, 320);
      while (s.now < 600) {
        frames.length = 0;
        s.advance(1000 / hz);
        assert.equal(frames[0].x, 300);
        assert.ok(frames[0].file.endsWith('lv0' + queue[0] + '.png'));
        if (s.now < readyAt) {
          assert.equal(frames.length, 1, 'show the falling ball alone during cooldown');
        } else {
          assert.equal(frames.length, 2);
          assert.ok(frames[1].file.endsWith('lv0' + queue[1] + '.png'));
          assert.equal(frames[1].x, 300, 'next ball jumped sideways');
          assert.equal(frames[1].y, s.debug.spawnY, 'next ball bobbed with the previous drop');
        }
      }
    }
  }

  // A smaller next ball can reach closer to the wall under the same pointer.
  for (const edge of [0, width]) {
    const s = await session('resize at wall', 7, '512');
    let preview;
    s.ctx.translate = x => { preview = x; };
    s.drop(edge);
    for (let i = 0; i < 45; i++) s.advance();
    s.drop(edge);
    assert.equal(preview, s.engine.world.bodies.at(-1).position.x);
  }
}

async function responsiveControls() {
  let heldPosition;
  for (const hz of [30, 60, 120, 144]) {
    const s = await session('buffered release', 13, '1234');
    s.drop(120);
    const advanceTo = ms => {
      while (s.now < ms) s.advance(Math.min(ms - s.now, 1000 / hz));
    };
    advanceTo(100);
    s.drop(220);
    assert.equal(s.debug.state().queuedX, null, 'ignore accidental double taps');
    advanceTo(250);
    s.drop(300, 'touch');
    advanceTo(300);
    s.drop(460, 'touch');
    advanceTo(319);
    assert.ok(Math.abs(s.debug.state().queuedX - 460) < 1e-8, 'keep only the latest release');
    assert.deepEqual(s.debug.state().levels, [1]);
    s.advance(1000 / hz);
    assert.deepEqual(s.debug.state().levels, [1, 2]);
    assert.ok(Math.abs(s.engine.world.bodies.at(-1).position.x - 460) < 1e-8);
    assert.equal(s.debug.state().queuedX, null);
    assert.equal(s.debug.state().nextLevel, 4);

    const keys = await session('held arrows', 1, '123');
    let x = width / 2;
    keys.ctx.translate = value => { x = value; };
    keys.win.fire('keydown', { key: 'ArrowRight' });
    for (let frame = 0; frame < hz / 3; frame++) {
      const previous = x;
      if (frame === 4) {
        keys.get('#game').fire('pointermove', { pointerType: 'mouse', pointerId: 1, clientX: 42 });
      }
      keys.advance(1000 / hz);
      assert.ok(x > previous, 'a held key moves every frame without OS repeat');
    }
    heldPosition ??= x;
    assert.ok(Math.abs(x - heldPosition) < 1, 'aim speed must be independent of refresh rate');
    keys.win.fire('keyup', { key: 'ArrowRight' });
    const released = x;
    keys.advance(80);
    assert.equal(x, released);
    keys.win.fire('keydown', { key: ' ' });
    assert.equal(keys.engine.world.bodies.at(-1).position.x, released);
  }

  const touch = await session('pointer ownership', 4, '123');
  const canvas = touch.get('#game');
  const first = { pointerType: 'touch', pointerId: 1, clientX: 150 };
  const second = { ...first, pointerId: 2, clientX: 440, isPrimary: false };
  canvas.fire('pointerdown', first);
  canvas.fire('pointerdown', second);
  canvas.fire('pointermove', second);
  canvas.fire('pointerup', second);
  assert.equal(touch.debug.state().ballCount, 0, 'another finger cannot release the shot');
  canvas.fire('pointerup', { ...first, clientX: 225 });
  assert.equal(touch.engine.world.bodies.at(-1).position.x, 225);
  for (const event of ['pointercancel', 'lostpointercapture']) {
    canvas.fire('pointerdown', first);
    canvas.fire(event, first);
    touch.advance(330);
    canvas.fire('pointerup', first);
    assert.equal(touch.debug.state().ballCount, 1);
  }

  const cancel = await session('focus loss', 2, '123');
  cancel.drop(250);
  cancel.advance(300);
  cancel.win.fire('keydown', { key: 'Enter' });
  assert.equal(cancel.debug.state().queuedX, 250);
  cancel.win.fire('blur');
  cancel.advance(60);
  assert.equal(cancel.debug.state().queuedX, null);
  assert.deepEqual(cancel.debug.state().levels, [1]);

  cancel.drop(420);
  cancel.advance(275);
  cancel.drop(330);
  cancel.win.fire('keydown', { key: 'ArrowLeft' });
  assert.equal(cancel.debug.state().queuedX, null, 're-aiming cancels a buffered release');
  cancel.document.fire('visibilitychange');
  cancel.advance(80);
  cancel.win.fire('keydown', { key: 'Enter' });
  assert.equal(cancel.engine.world.bodies.at(-1).position.x, 322, 'no held arrow after tab switch');
}

async function inputAndMotion() {
  // The widest droppable ball must fit above the line with room for its rim.
  // A matching ball parked just below the line should still accept the drop.
  const edge = await session('last open lane', 16, '511');
  const largest = Math.max(...radii.slice(0, 6));
  assert.ok(edge.debug.spawnY >= largest + 3);
  assert.ok(edge.debug.spawnY + largest <= warningLine - 3);
  if (tuning !== original) assert.ok(warningLine <= height * 0.2);
  Matter.Sleeping.set(edge.spawn(5, 300, warningLine + 1 + radii[5]), true);
  edge.drop(300);
  assert.equal(edge.debug.state().ballCount, 2);
  for (let i = 0; i < 30 && !edge.debug.state().mergeCount; i++) edge.advance();
  assert.deepEqual(edge.debug.state().levels, [6]);

  // Even the largest ball can rescue a lane after the danger timer starts.
  const rescue = await session('over the line', 2, '513');
  const target = rescue.spawn(5, 300, warningLine - 55 + radii[5]);
  Matter.Sleeping.set(target, true);
  for (let i = 0; i < 100; i++) rescue.advance();
  assert.ok(rescue.debug.state().dangerMs > 0);
  rescue.win.fire('keydown', { key: 'Enter' });
  const shot = rescue.engine.world.bodies.at(-1);
  assert.equal(shot.position.x, 300);
  assert.ok(shot.position.y < rescue.debug.spawnY);
  assert.ok(target.position.y - shot.position.y >= 2 * radii[5]);
  for (let i = 0; i < 20 && !rescue.debug.state().mergeCount; i++) rescue.advance();
  assert.deepEqual(rescue.debug.state().levels, [6]);
  assert.equal(rescue.debug.state().dangerMs, 0);

  // No room for the center on the requested line. Show the actual entry point.
  const s = await session('top edge', 1, '541');
  const obstacle = s.spawn(1, 300, s.debug.spawnY);
  Matter.Sleeping.set(obstacle, true);
  let pose, preview;
  s.ctx.translate = (x, y) => { pose = { x, y }; };
  s.ctx.drawImage = img => { preview = { ...pose, file: img.file }; };
  s.advance(1);
  assert.ok(preview.file.endsWith('lv05.png'));
  assert.ok(preview.y >= radii[5], 'the held ball must remain fully visible');
  s.drop(300, 'touch');
  const placed = s.engine.world.bodies.at(-1);
  assert.equal(placed.plugin.level, 5);
  assert.equal(placed.position.x, preview.x);
  assert.notEqual(preview.x, 300);
  assert.ok(placed.position.y >= 0);
  assert.ok(Math.hypot(placed.position.x - 300, placed.position.y - s.debug.spawnY) >= radii[1] + radii[5]);
  s.drop(300);
  s.win.fire('keydown', { key: 'Enter' });
  assert.equal(s.debug.state().ballCount, 2, 'successful drops start the cooldown');
  assert.equal(s.debug.state().pendingDrops, 1);
  assert.equal(s.debug.state().currentLevel, 4);
  assert.equal(s.debug.state().nextLevel, 1);
  s.advance(330);
  s.win.fire('keydown', { key: 'ArrowLeft' });
  s.drop(550);
  assert.equal(s.debug.state().ballCount, 3);

  // Follow a falling ball in the same lane without waiting for another frame.
  const moving = await session('falling through the entrance', 11, '512');
  const previous = moving.spawn(3, 310, moving.debug.spawnY);
  Matter.Body.setVelocity(previous, { x: 0, y: 6 });
  moving.drop(310);
  assert.equal(moving.debug.state().queuedX, null);
  const follow = moving.engine.world.bodies.at(-1);
  assert.ok(Math.abs(follow.position.x - 310) < 1e-8);
  assert.ok(follow.position.y + radii[5] > 0);
  assert.equal(follow.plugin.level, 5);
  assert.ok(previous.position.y - follow.position.y >= radii[3] + radii[5]);
  assert.equal(moving.debug.state().currentLevel, 1);

  // Between these two obstacles the drop can only enter from above the board.
  const gap = await session('narrow entrance', 17, '524');
  const centerY = Math.sqrt((radii[5] + radii[6]) ** 2 - 150 ** 2) - 12;
  for (const x of [150, 450]) Matter.Sleeping.set(gap.spawn(6, x, centerY), true);
  gap.drop(300);
  const between = gap.engine.world.bodies.at(-1);
  assert.equal(between.plugin.level, 5);
  assert.equal(between.position.x, 300);
  assert.ok(between.position.y < 0 && between.position.y >= -radii[5] / 2);
  assert.ok(Math.hypot(150, centerY - between.position.y) >= radii[5] + radii[6]);

  const full = await session('occupied top row', 17, '524');
  for (const x of [100, 500]) Matter.Sleeping.set(full.spawn(4, x, 55), true);
  const middle = full.spawn(4, 300, 55);
  Matter.Sleeping.set(middle, true);
  full.drop(120);
  full.drop(300, 'touch');
  full.advance();
  assert.equal(full.debug.state().queuedX, 300);
  assert.equal(full.debug.state().dropReadyAt, 0);
  assert.equal(full.debug.state().currentLevel, 5);
  assert.equal(full.debug.state().nextLevel, 2);
  assert.equal(full.debug.state().ballCount, 3);
  Matter.Body.setPosition(middle, { x: 300, y: 600 });
  full.advance();
  assert.equal(full.debug.state().queuedX, null);
  assert.equal(full.debug.state().ballCount, 4);
  assert.equal(full.debug.state().currentLevel, 2);
  assert.equal(full.debug.state().nextLevel, 4);
  assert.equal(full.engine.world.bodies.at(-1).position.x, 300);

  const merge = await session('moving merge', 7);
  const a = merge.spawn(1, 250, 400);
  const b = merge.spawn(1, 250 + 2 * radii[1] - 2, 400);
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

  const anim = await session('interpolation', 1, '21');
  const ball = anim.spawn(1, 300, 400);
  Matter.Body.setAngle(ball, 3.2);
  Matter.Body.setAngularVelocity(ball, 0.1);
  let y, angle;
  anim.ctx.translate = (x, value) => { y = value; };
  anim.ctx.rotate = value => { angle = value; };
  const poses = [];
  anim.ctx.drawImage = img => {
    if (img.file?.endsWith('lv01.png')) poses.push({ y, angle });
  };
  anim.advance();
  anim.advance(step / 2);
  const halfway = poses.at(-1);
  assert.ok(Math.abs(halfway.y - (400 + ball.position.y) / 2) < 1e-8);
  assert.ok(Math.abs(halfway.angle - (3.2 + ball.angle) / 2) < 1e-8);
}

async function comboClears() {
  const s = await session('progressive clears', 12, '451');
  for (const x of [100, 300, 500]) s.debug.mergePair(1, x, 700);
  for (let i = 0; i < 305; i++) s.advance();
  assert.equal(s.debug.state().combo, 3, 'waiting to aim must not expire a combo');
  assert.equal(s.debug.state().score, 10 + 15 + 20);

  s.spawn(1, 80, 300);
  s.spawn(3, 480, 300);
  s.spawn(4, 300, 300);
  s.drop(300);
  for (let i = 0; i < 60; i++) s.advance();
  assert.equal(s.debug.state().combo, 4);
  assert.deepEqual(s.debug.state().levels, [2, 2, 2, 3, 5]);
  assert.equal(s.debug.state().score, 45 + 50 * 3);

  // Both pairs must merge before the fifth and sixth clears, including the new twos.
  s.debug.mergePair(1, 120, 150);
  s.debug.mergePair(1, 480, 150);
  s.spawn(1, 300, 150);
  s.advance(step + 0.01);
  assert.deepEqual(s.debug.state().levels, [5, 1], 'do not repeat the fourth clear');
  assert.equal(s.debug.state().combo, 6);
  assert.equal(s.debug.state().score, 195 + 40 + 50);
  s.debug.mergePair(2, 120, 150);
  s.advance(step + 0.01);
  assert.deepEqual(s.debug.state().levels, [5, 1, 3]);
  assert.equal(s.debug.state().score, 285 + 20 * 5);

  // Removing a sleeping support on four must let the ball above roll into five.
  const cascade = await session('clear support', 32);
  const floor = height - 3;
  const lower = cascade.spawn(1, 300, floor - radii[1]);
  const upper = cascade.spawn(2, 300, lower.position.y - radii[1] - radii[2] + 1);
  cascade.spawn(2, 300 - 2 * radii[2] + 4, floor - radii[2]);
  cascade.advance(step + 0.01);
  Matter.Sleeping.set(upper, true);
  Matter.Sleeping.set(lower, true);
  for (const x of [70, 190, 400, 540]) cascade.debug.mergePair(1, x, 170);
  cascade.advance(step + 0.01);
  assert.equal(cascade.debug.state().combo, 4);
  for (let i = 0; i < 60 && cascade.debug.state().combo < 5; i++) cascade.advance();
  assert.equal(cascade.debug.state().combo, 5);
  assert.deepEqual(cascade.debug.state().levels, [3]);
}

async function rapidDrops() {
  const s = await session('rapid drops', 7, '113');
  s.drop(120);
  for (let i = 0; i < 21; i++) s.advance();
  s.drop(120);
  assert.equal(s.debug.state().pendingDrops, 2);
  for (let i = 0; i < 90 && !s.debug.state().score; i++) s.advance();
  assert.equal(s.debug.state().combo, 1, 'wait for the pile to settle');
  assert.equal(s.debug.state().pendingDrops, 1);
  for (let i = 0; i < 180; i++) s.advance();
  assert.equal(s.debug.state().combo, 0, 'one merge cannot cover two drops');
  s.debug.mergePair(3, 420, 600);
  s.advance(step + 0.01);
  assert.equal(s.debug.state().score, 10 + 30);

  // A later throw in a separate lane must not postpone a settled miss.
  const miss = await session('unrelated drop', 12, '314');
  miss.debug.mergePair(1, 100, 700);
  miss.debug.mergePair(1, 300, 700);
  for (let i = 0; i < 120; i++) miss.advance();
  assert.equal(miss.debug.state().combo, 2);
  miss.drop(500);
  for (let i = 0; i < 55; i++) miss.advance();
  miss.drop(200);
  for (let i = 0; i < 50; i++) miss.advance();
  const [landed, falling] = miss.debug.bodies().slice(2);
  assert.ok(landed.y > 780 && landed.speed < 0.1 && falling.vy > 10);
  assert.equal(miss.debug.state().combo, 0, 'another falling ball cannot carry a missed combo');

  // The same two merges can reach collisionStart in either order. The third
  // throw, still in flight, must be the one left to settle in both cases.
  for (const [direct, indirect] of [[100, 335], [335, 100]]) {
    const pair = await session('simultaneous throws', 12, '1135');
    for (const x of [100, 220]) {
      pair.drop(x);
      pair.advance(330);
    }
    pair.drop(500);
    const [a, b] = pair.engine.world.bodies.filter(body => !body.isStatic);
    Matter.Body.setPosition(a, { x: direct - 25, y: 780 });
    Matter.Body.setPosition(b, { x: direct + 25, y: 780 });
    pair.debug.mergePair(1, indirect, 780);
    for (let i = 0; i < 41; i++) pair.advance();
    assert.equal(pair.debug.state().combo, 2);
    assert.equal(pair.debug.state().pendingDrops, 1);
    for (let i = 0; i < 120; i++) pair.advance();
    assert.equal(pair.debug.state().combo, 0);
  }
}

async function boxSkill() {
  for (let level = 1; level <= 10; level++) {
    // Space out real merges vertically so their results never hit the test pair.
    const s = await openSession('box vs ' + level, 4, '4513', {
      tuning: { ...tuning, height: 8500 }, totals,
    });
    const state = s.debug.state;
    const toggle = () => s.get('#boxSkill').fire('click');
    const effect = s.get('#jokerEffect');
    let y = 1000;
    function merge(pairLevel) {
      s.debug.mergePair(pairLevel, 300, y);
      s.advance(step + 0.01);
      y += 500;
    }
    merge(5);
    for (let i = 0; i < 10; i++) merge(8);
    merge(3);
    assert.equal(state().score, 9950);
    const { dangerY, dangerLimitMs } = state();
    toggle();
    assert.equal(state().boxSkill, 'locked');
    // Trigger both an exact threshold hit and a jump across it.
    merge(level === 1 ? 1 : 2);
    const unlockedScore = state().score;
    assert.equal(unlockedScore, level === 1 ? 10000 : 10050);
    assert.equal(state().boxSkill, 'ready');
    toggle();
    assert.equal(state().boxSkill, 'selected');
    toggle();
    assert.equal(state().boxSkill, 'ready');

    s.drop(100);
    toggle();
    s.drop(400); // cooldown
    assert.equal(state().boxSkill, 'selected');
    for (let i = 0; i < 19; i++) s.advance();
    s.drop(100);
    assert.equal(state().boxSkill, 'selected', 'cooldown must preserve the skill');
    assert.equal(effect.hidden, true, 'selection and cooldown must not play the animation');
    assert.equal(state().queuedX, null, 'never buffer an early wildcard release');
    s.advance();

    // Alternate creation order to exercise both sides of the Matter collision pair.
    const targetFirst = level % 2 === 1;
    const targetY = targetFirst && level <= 5 ? dangerY - 55 + radii[level] : 360;
    const spawnTarget = () => Matter.Sleeping.set(s.spawn(level, 400, targetY), true);
    if (targetFirst) spawnTarget();
    if (level === 3) {
      // Even a queued wildcard must be cancellable and cost nothing until it enters.
      const blockers = [150, 450].map(x => s.spawn(7, x, 0));
      s.drop(400);
      assert.equal(state().queuedX, 400);
      assert.equal(state().boxSkill, 'selected');
      toggle();
      assert.equal(state().queuedX, null);
      assert.equal(state().boxSkill, 'ready');
      toggle();
      s.drop(400);
      assert.equal(state().queuedX, 400);
      assert.equal(effect.hidden, true, 'wait for the queued ball to enter');
      for (const ball of blockers) Matter.Body.setPosition(ball, { x: ball.position.x, y: 8000 });
      s.advance();
      assert.equal(state().queuedX, null);
    } else {
      s.drop(400);
    }
    const box = s.engine.world.bodies.at(-1);
    assert.equal(box.plugin.level, 0);
    assert.equal(box.circleRadius, s.debug.radii[3]);
    if (!targetFirst) spawnTarget();
    assert.equal(state().boxSkill, 'used');
    assert.equal(effect.hidden, false, 'play the animation on successful release');
    effect.fire('animationend', { target: effect, pseudoElement: '::before' });
    effect.fire('animationend', { target: {} });
    assert.equal(effect.hidden, false, 'the card and text finish before the whole effect');
    if (level !== 1) {
      effect.fire('animationend', { target: effect });
      assert.equal(effect.hidden, true);
    }
    assert.deepEqual([state().currentLevel, state().nextLevel], [5, 1]);
    assert.equal(state().dangerY, dangerY);
    assert.equal(state().dangerLimitMs, dangerLimitMs);
    let hit;
    Matter.Events.on(s.engine, 'collisionStart', ({ pairs }) => {
      hit ??= pairs.find(p => p.bodyA === box || p.bodyB === box);
    });
    for (let i = 0; i < 40; i++) s.advance();
    assert.ok(hit && (targetFirst ? hit.bodyB : hit.bodyA) === box, 'missing expected box contact');
    if (level <= 5) {
      assert.equal(state().levels.at(-1), level + 1);
      assert.equal(state().combo, 14);
      assert.equal(state().score, unlockedScore + points[level + 1] * 5);
    } else {
      assert.ok(state().levels.includes(0));
      assert.equal(state().score, unlockedScore);
    }
    toggle();
    s.drop(100);
    assert.equal(state().levels.at(-1), 5, 'the reserved ball must drop next');
    assert.deepEqual([state().currentLevel, state().nextLevel], [1, 3]);
    assert.equal(state().boxSkill, 'used');
    assert.equal(effect.hidden, level !== 1, 'ordinary drops must not replay the effect');
    s.start('#restartBtn');
    assert.equal(effect.hidden, true, 'clear any unfinished animation on restart');
    assert.equal(state().boxSkill, 'locked');
  }
}

async function dangerResets() {
  const s = await session('last-second merges', 15);
  // Keep one old ball over the line, away from the merging pairs.
  Matter.Sleeping.set(s.spawn(4, 100, 110), true);
  const tick = () => s.advance(step + 0.001);
  for (let i = 0; i < 180 && s.debug.state().dangerMs < baseLimitMs - 30; i++) tick();
  assert.ok(s.debug.state().dangerMs >= baseLimitMs - 30);
  s.debug.mergePair(1, 420, 680);
  tick();
  assert.equal(s.debug.state().dangerMs, 0, 'the merging step must not consume grace time');
  for (let i = 0; i < 30; i++) tick();
  assert.ok(s.debug.state().dangerMs >= 490);
  s.debug.mergePair(9, 300, 420);
  tick();
  assert.equal(s.debug.state().state, 'paused');
  s.advance(5000);
  assert.equal(s.debug.state().dangerMs, 0);
  s.get('#continueBtn').fire('click');
  assert.equal(s.debug.state().dangerLimitMs, baseLimitMs);
  for (let i = 0; i < Math.round(baseLimitMs / step) - 1; i++) tick();
  assert.equal(s.debug.state().combo, 2);
  assert.equal(s.debug.state().state, 'playing');
  tick();
  tick();
  assert.equal(s.debug.state().state, 'over', 'persistent danger must still end the round');
  s.get('#restartBtn').fire('click');
  assert.equal(s.debug.state().combo, 0);
  assert.equal(s.debug.state().dangerMs, 0);
}

function loseAndRetry(s) {
  // Hold the pile over the line until both the spawn grace and warning expire.
  Matter.Sleeping.set(s.spawn(4, 100, 110), true);
  const { dangerY, dangerLimitMs } = s.debug.state();
  const fillRect = s.ctx.fillRect;
  let progressWidth = 0;
  s.ctx.fillRect = (x, y, w, h) => {
    if (x === 10 && y === dangerY - 2 && h === 4) progressWidth = w;
  };
  for (let i = 0; i < 240 && s.debug.state().state === 'playing'; i++) {
    s.advance();
    const { dangerMs } = s.debug.state();
    if (dangerMs > 0 && dangerMs < dangerLimitMs) {
      const expected = (width - 20) * dangerMs / dangerLimitMs;
      assert.ok(Math.abs(progressWidth - expected) < 1e-6, 'warning progress must use the loss timer');
    }
  }
  s.ctx.fillRect = fillRect;
  const end = s.debug.state();
  assert.equal(end.state, 'over');
  assert.ok(end.dangerMs > end.dangerLimitMs && end.dangerMs <= end.dangerLimitMs + step + 0.001);
  s.start('#againBtn');
  assert.equal(s.debug.state().roundPeak, 0);
}

async function highDropRelief() {
  // Direct matches above a deep gap include a wildcard already on the board.
  for (const partner of [0, 1]) {
    const pair = await session('pair above a gap', 106, '111');
    Matter.Sleeping.set(pair.spawn(partner, 90, 410), true);
    pair.drop(90);
    assert.equal(pair.debug.state().ballCount, 2);
    assert.equal(pair.debug.state().highDrops, 0);
  }

  // Both stacking high and aiming for a partner matter. Vary them independently.
  const cases = [
    { high: 0, aimed: 18, steps: 0 },
    { high: 4, aimed: 18, steps: 0 },
    { high: 7, aimed: 18, steps: 3 },
    { high: 10, aimed: 12, steps: 0 },
    { high: 10, aimed: 15, steps: 3 },
    { high: 10, aimed: 18, steps: 6 },
    { high: 11, aimed: 19, steps: 6 },
  ];
  for (const { high, aimed, steps } of cases) {
    const pairs = tuning === original ? 0 : aimed;
    const granted = tuning === original ? 0 : steps;
    const s = await session('high drops ' + high, 107, '1'.repeat(pairs + high + 2));
    const opening = s.debug.state().dangerY;
    assert.equal(opening, warningLine);
    const parked = s.spawn(2, 50, opening + 32 + radii[2]);
    Matter.Sleeping.set(parked, true);
    Matter.Sleeping.set(s.spawn(1, 520, opening + 10 + radii[1]), true);
    const walls = () => s.engine.world.bodies.filter(b => b.isStatic).map(b => b.bounds);
    const initialWalls = structuredClone(walls());
    for (let i = 0; i < pairs + high; i++) {
      const lane = i < pairs ? 520 : 50;
      s.drop(lane);
      // Keep the first-contact targets clear while we exercise actual input and cooldown.
      const ball = s.engine.world.bodies.at(-1);
      Matter.Body.setPosition(ball, { x: 51 + 82 * (i % 7), y: height - 45 - 82 * Math.floor(i / 7) });
      Matter.Sleeping.set(ball, true);
      s.drop(lane);
      const state = s.debug.state();
      assert.equal(state.ballCount, i + 3);
      assert.equal(state.aimedPairs, Math.min(i + 1, pairs));
      const stacked = Math.max(0, i + 1 - pairs);
      assert.equal(state.highDrops, tuning === original ? 0 : Math.min(stacked, 10));
      for (let tick = 0; tick < 20; tick++) s.advance(step + 0.001);
    }
    assert.equal(s.debug.state().dangerY, opening);
    assert.equal(s.debug.state().dangerLimitMs, baseLimitMs);
    s.debug.mergePair(8, 330, 395);
    s.advance(step + 0.01);
    assert.equal(s.debug.state().roundPeak, 9);
    // Read the odds before the new 9 falls into the parked balls and starts a cascade.
    assert.equal(s.debug.state().dangerY, opening);
    assert.equal(s.debug.state().dangerLimitMs, baseLimitMs + granted * 30);
    const relief = granted / 6;
    // The parked 2 blocks a direct pair. Both the aimed 1 and the preview 1
    // predict the same level, so its two weights should add up.
    const prediction = 0.20 * relief;
    const base = Array(5).fill((1 - prediction) / 5);
    base[0] += prediction;
    const odds = s.debug.dropChances();
    assert.ok(odds.every(p => p > 0));
    assert.ok(Math.abs(odds.reduce((sum, p) => sum + p, 0) - 1) < 1e-10);
    const bonus = odds.reduce((sum, p, i) => sum + Math.max(0, p - base[i]), 0);
    const expected = relief * 0.1;
    assert.ok(Math.abs(bonus - expected) < 1e-9, 'only the late phase gets the capped match bonus');
    if (high === 10) {
      const blocked = s.debug.dropChances();
      s.get('#game').fire('pointermove', { pointerType: 'mouse', clientX: 520 });
      const direct = s.debug.dropChances();
      assert.ok(Math.abs(blocked[0] - direct[0] - prediction / 2) < 1e-10);
      assert.ok(Math.abs(direct[1] - blocked[1] - prediction / 2) < 1e-10);
      assert.equal(s.debug.state().nextLevel, 1);
    }
    assert.equal(parked.circleRadius, radii[2]);
    assert.deepEqual(walls(), initialWalls);
    for (let tick = 0; tick < 30; tick++) {
      s.advance();
      assert.equal(s.debug.state().dangerY, opening);
    }
    assert.equal(s.debug.state().dangerLimitMs, baseLimitMs + granted * 30);
    loseAndRetry(s);
    assert.equal(s.debug.state().highDrops, 0);
    assert.equal(s.debug.state().aimedPairs, 0);
    assert.equal(s.debug.state().dangerLimitMs, baseLimitMs);
    assert.equal(s.debug.state().dangerY, opening);
  }
}

async function adaptiveDifficulty() {
  // The same input can set up a pair only when the matching ball is exposed.
  for (const covered of [false, true]) {
    const aim = await openSession('aimed pair', 100, '12', { tuning, totals, draw: () => 0.49 });
    Matter.Sleeping.set(aim.spawn(1, 300, height - 3 - radii[1]), true);
    if (covered) Matter.Sleeping.set(aim.spawn(4, 300, 520), true);
    const odds = aim.debug.dropChances();
    assert.ok(Math.abs(odds.reduce((sum, p) => sum + p, 0) - 1) < 1e-10);
    const repeat = tuning === original ? 0.2 : (covered ? 0.12 : 0.38);
    assert.equal(odds[1], repeat);
    aim.drop(300);
    assert.equal(aim.debug.state().currentLevel, 2, 'keep the announced ball');
    assert.equal(aim.debug.state().nextLevel, repeat === 0.38 ? 2 : 3);
  }

  // This draw normally gives level 3. Full help on level 2 shifts it into that range.
  const early = await openSession('early losses', 101, '', { tuning, totals, draw: () => 0.45 });
  for (let i = 0; i < 3; i++) {
    early.drop(300);
    early.get('#restartBtn').fire('click');
  }
  assert.equal(early.debug.state().difficulty.early, 0, 'restarts must not farm assistance');
  loseAndRetry(early);
  assert.equal(early.debug.state().difficulty.early, 0, 'one loss does not start a streak bonus');
  loseAndRetry(early);
  assert.ok(early.debug.state().difficulty.early > 0);
  loseAndRetry(early);
  const uniform = [0.2, 0.2, 0.2, 0.2, 0.2];
  const base = tuning === original ? uniform : [0.22, 0.22, 0.12, 0.22, 0.22];
  const nearLine = early.debug.state().dangerY + 10;
  Matter.Sleeping.set(early.spawn(3, 110, height - 3 - radii[3]), true);
  assert.deepEqual(early.debug.dropChances(), base, 'no bias on a low pile');
  Matter.Sleeping.set(early.spawn(6, 110, nearLine + radii[6]), true);
  assert.deepEqual(early.debug.dropChances(), base, 'a buried target cannot be paired');
  Matter.Sleeping.set(early.spawn(2, 510, nearLine + radii[2]), true);
  assert.ok(Math.abs(early.debug.dropChances()[1] - (base[1] + 0.10)) < 1e-10);
  assert.ok(Math.abs(early.debug.dropChances()[2] - (base[2] - 0.025)) < 1e-10);
  assert.equal(early.debug.state().nextLevel, 3);
  early.drop(300);
  assert.equal(early.debug.state().currentLevel, 3);
  assert.equal(early.debug.state().nextLevel, 2);

  const s = await session('stuck on nine', 102);
  assert.equal(s.debug.state().difficulty.early, 0, 'a fresh page forgets earlier losses');
  // The same stack should stay over the line after the merge resets the timer.
  Matter.Sleeping.set(s.spawn(1, 75, warningLine - 12 + radii[1]), true);
  for (let i = 0; i < 120; i++) s.advance();
  assert.ok(s.debug.state().dangerMs > 0);
  for (let i = 0; i < 2; i++) {
    const preview = s.get('#nextImg').src;
    const { currentLevel, nextLevel } = s.debug.state();
    s.debug.mergePair(8, 300, 630);
    s.advance(step + 0.01);
    assert.equal(s.debug.state().roundPeak, 9);
    assert.equal(s.debug.state().dangerMs, 0);
    for (let tick = 0; tick < 30; tick++) s.advance();
    assert.equal(s.debug.state().dangerY, warningLine);
    assert.equal(s.debug.state().dangerActive, i === 0);
    if (i === 0) assert.ok(s.debug.state().dangerMs > 450);
    else assert.equal(s.debug.state().dangerMs, 0);
    assert.equal(s.debug.state().currentLevel, currentLevel);
    assert.equal(s.debug.state().nextLevel, nextLevel);
    assert.equal(s.get('#nextImg').src, preview);
    loseAndRetry(s);
    assert.equal(s.debug.state().dangerY, warningLine);
    if (i === 0) assert.equal(s.debug.state().difficulty.late, 0);
  }
  const { early: beforeNine, late } = s.debug.state().difficulty;
  assert.equal(beforeNine, 0);
  assert.ok(late > 0 && late <= 1);

  // A single exposed match near the line. Keep it fixed across the level-nine merge.
  Matter.Sleeping.set(s.spawn(3, 80, nearLine + radii[3]), true);
  const { currentLevel, nextLevel } = s.debug.state();
  const expected = uniform.map((p, i) => {
    if (tuning === original) return p;
    return i + 1 === nextLevel ? 0.12 : 0.22;
  });
  assert.deepEqual(s.debug.dropChances(), expected);
  s.debug.mergePair(8, 300, 630);
  s.advance(step + 0.01);
  assert.equal(s.debug.state().currentLevel, currentLevel);
  assert.equal(s.debug.state().nextLevel, nextLevel);
  const single = s.debug.dropChances();
  assert.ok(single[2] > 0.2 && single[2] <= 0.3 + 1e-10);
  Matter.Sleeping.set(s.spawn(2, 520, nearLine + radii[2]), true);
  const chances = s.debug.dropChances();
  assert.ok(chances[1] > 0.2 && chances[2] > 0.2);
  assert.ok(chances[1] + chances[2] <= 0.5 + 1e-10, 'matches share the probability boost');
  assert.ok(Math.abs(chances.reduce((sum, p) => sum + p, 0) - 1) < 1e-10);
  s.drop(300);
  assert.equal(s.debug.state().currentLevel, nextLevel, 'honor the announced preview');

  // Merge the existing nine into a red center, then keep playing past the win.
  s.spawn(9, 300, 630 - 2 * radii[9] + 5);
  s.advance(step + 0.01);
  assert.equal(s.debug.state().state, 'paused');
  s.get('#continueBtn').fire('click');
  assert.equal(s.debug.state().roundPeak, 10);
  assert.equal(s.debug.state().dangerY, warningLine);
  assert.deepEqual(s.debug.dropChances(), uniform);
  loseAndRetry(s);
  assert.equal(s.debug.state().difficulty.early, 0, 'a continued win is not a loss');
  assert.ok(s.debug.state().difficulty.late < late, 'a win reduces assistance');
}

async function boundaryVelocities() {
  // Inject beyond the thick wall so this exercises containment independently of Matter's solver.
  for (const [x, y, vx, vy] of [[-150, 435, -3, 2], [750, 435, -3, 2], [400, height + 160, 2, 3], [400, height + 160, 2, -3]]) {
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
    s.spawn(9, radii[9], height - radii[9]);
    s.spawn(8, width - radii[8], height - radii[8]);
    // Keep the test ball wider than the opening between the two supports.
    const gap = width - 2 * (radii[9] + radii[8]);
    const bridge = radii.findIndex((r, level) => level >= 2 && r * 2 > gap + 8);
    const upper = pocket === 'two balls'
      ? s.spawn(bridge, 2 * radii[9] + gap / 2, 480)
      : s.spawn(1, 32, 485);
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
  // These queues still leave a dense pile after the combo clears have settled.
  // Use a separate dense fixture for each geometry, keeping the same thresholds.
  const seeds = tuning === original ? [17, 98, 111, 180, 183] : [86, 191, 195, 349, 360];
  for (const seed of seeds) {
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
  const floor = height - 3;
  const base = s.spawn(6, radii[6] + 3, floor - radii[6]);
  // Both circles touch the left wall. Start one unit above their contact point.
  const verticalGap = 2 * Math.sqrt(radii[1] * radii[6]);
  const upper = s.spawn(1, radii[1] + 3, base.position.y - verticalGap - 1);
  const far = s.spawn(2, width - radii[2] - 4, floor - radii[2]);
  for (let i = 0; i < 420; i++) s.advance();
  assert.ok(upper.isSleeping && far.isSleeping);
  assert.equal(Matter.Query.collides(upper, [base]).length, 1);

  const startY = upper.position.y;
  const partner = s.spawn(6, base.position.x + 2 * radii[6] - 1, base.position.y);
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
  assert.ok(s.debug.bodies()[0].y > height - 100, 'fresh round must still collide with the floor');
}

(async () => {
  radii = (await session('dimensions', 0)).debug.radii;
  // Captured from the two original escaping rounds, in drop order.
  await play('alternating', 38, '2411344125452234341313232413311532351312445543443131434435535155');
  await play('right', 40, '25132515153143544455312422432242411311534215333525543235113');
  await boundaryVelocities();
  await steadyDropPreview();
  await responsiveControls();
  await inputAndMotion();
  await comboClears();
  await rapidDrops();
  await boxSkill();
  await dangerResets();
  await highDropRelief();
  await adaptiveDifficulty();
  await supports();
  await densePiles();
  await wakeAfterContactChanges();
  await floorMerges();
  console.log('Passed seeds 38/40, input, combos, clears, danger resets, interpolation, rolling, supports, and 144 floor merges.');
  for (const mode of ['left', 'right', 'alternating', 'random', 'crowded']) {
    for (let seed = 1; seed <= 40; seed++) await play(mode, seed);
  }
  assert.ok(totals.gameOvers > 0, 'danger line never ended a round');
  console.log(totals);
})().catch(error => { console.error(error); process.exitCode = 1; });
