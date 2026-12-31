import test from 'node:test';
import assert from 'node:assert/strict';
import { Live2DPhysicsEngine } from '../src/engine/physics.ts';
import { mapGyroTiltToLive2DParams } from '../src/engine/gyroTracker.ts';
import { createDefaultParams } from '../src/types/live2d.ts';

const TEST_PHYSICS_CONFIG = {
  enabled: true,
  hairStiffness: 1.0,
  hairDamping: 1.0,
  eyeJellyIntensity: 1.0,
  clothIntensity: 1.0,
  earBounce: 1.0,
  bustIntensity: 1.0,
  bustSoftness: 1.0,
  breathEnabled: false,
  breathSpeed: 1.0,
  breathAmp: 0.5,
  autoBlink: false,
  blinkInterval: 4.0,
  ledPulse: false,
};

const ALL_GRAVITY_OUTPUTS = [
  'ParamHairFront',
  'ParamHairSide1',
  'ParamHairSide2',
  'ParamHairBack1',
  'ParamHairBack2',
  'ParamAhoge',
  'ParamSkirtSway',
  'ParamRibbonSway',
  'ParamTailSway',
  'ParamBustX',
];

function settlePhysics(paramOverrides = {}, externalForce = undefined, warmupSteps = 240, avgSteps = 1) {
  const engine = new Live2DPhysicsEngine();
  const input = { ...createDefaultParams(), ...paramOverrides };
  let out = input;
  for (let i = 0; i < warmupSteps; i++) {
    out = engine.update(1 / 60, input, TEST_PHYSICS_CONFIG, false, externalForce);
  }
  if (avgSteps <= 1) return { ...out };
  const sums = Object.fromEntries(ALL_GRAVITY_OUTPUTS.map((k) => [k, 0]));
  for (let i = 0; i < avgSteps; i++) {
    out = engine.update(1 / 60, input, TEST_PHYSICS_CONFIG, false, externalForce);
    for (const k of ALL_GRAVITY_OUTPUTS) sums[k] += out[k];
  }
  const avg = { ...out };
  for (const k of ALL_GRAVITY_OUTPUTS) avg[k] = sums[k] / avgSteps;
  return avg;
}

test('positive ParamAngleZ (clockwise right tilt) settles all head hair and ahoge chains toward +X', () => {
  const right = settlePhysics({ ParamAngleZ: 30 });
  const left = settlePhysics({ ParamAngleZ: -30 });

  for (const key of [
    'ParamHairFront',
    'ParamHairSide1',
    'ParamHairSide2',
    'ParamHairBack1',
    'ParamHairBack2',
    'ParamAhoge',
  ]) {
    assert.ok(right[key] > 0.3, `expected ${key} > 0.3 at ParamAngleZ=+30, got ${right[key]}`);
    assert.ok(left[key] < -0.3, `expected ${key} < -0.3 at ParamAngleZ=-30, got ${left[key]}`);
  }
});

test('positive ParamBodyAngleZ settles hair, cloth, whale tail, and bust consistently toward +X without clipping', () => {
  const right = settlePhysics({ ParamBodyAngleZ: 12 }, undefined, 240, 360);
  const left = settlePhysics({ ParamBodyAngleZ: -12 }, undefined, 240, 360);

  for (const key of ALL_GRAVITY_OUTPUTS) {
    assert.ok(right[key] > 0.1, `expected ${key} > 0.1 at ParamBodyAngleZ=+12, got ${right[key]}`);
    assert.ok(left[key] < -0.1, `expected ${key} < -0.1 at ParamBodyAngleZ=-12, got ${left[key]}`);
    assert.ok(
      Math.abs(right[key]) < 1.0 && Math.abs(left[key]) < 1.0,
      `expected ${key} to stay below saturation headroom (< 1.0), got ${right[key]} / ${left[key]}`
    );
  }
});

test('positive externalForce.gravityX matches the +X polarity of positive roll angles', () => {
  const gravRight = settlePhysics({}, { gravityX: 0.9, gravityY: 0, impulseX: 0, impulseY: 0 }, 240, 360);
  const gravLeft = settlePhysics({}, { gravityX: -0.9, gravityY: 0, impulseX: 0, impulseY: 0 }, 240, 360);

  for (const key of ALL_GRAVITY_OUTPUTS) {
    assert.ok(gravRight[key] > 0.1, `expected ${key} > 0.1 for gravityX=+0.9, got ${gravRight[key]}`);
    assert.ok(gravLeft[key] < -0.1, `expected ${key} < -0.1 for gravityX=-0.9, got ${gravLeft[key]}`);
  }
});

test('counter-leaning negative roll under positive extGravX reduces local +X gravity instead of double-stacking', () => {
  const ext = { gravityX: 0.8, gravityY: 0, impulseX: 0, impulseY: 0 };
  const upright = settlePhysics({}, ext, 240, 360);
  const counterLean = settlePhysics({ ParamAngleZ: -10, ParamBodyAngleZ: -6 }, ext, 240, 360);
  const withGravityLean = settlePhysics({ ParamAngleZ: 10, ParamBodyAngleZ: 6 }, ext, 240, 360);

  for (const key of ALL_GRAVITY_OUTPUTS) {
    assert.ok(
      counterLean[key] < upright[key],
      `expected counter-lean ${key} (${counterLean[key]}) < upright (${upright[key]})`
    );
    assert.ok(
      withGravityLean[key] > upright[key],
      `expected with-gravity lean ${key} (${withGravityLean[key]}) > upright (${upright[key]})`
    );
  }
});

test('end-to-end gyro phone tilt drives all hair, cloth, tail, and bust outputs consistently toward world gravity', () => {
  for (const rollDeg of [25, 45]) {
    const rightGyro = mapGyroTiltToLive2DParams({ rollDeg, pitchDeg: 0 });
    const leftGyro = mapGyroTiltToLive2DParams({ rollDeg: -rollDeg, pitchDeg: 0 });
    const rightSettled = settlePhysics(rightGyro.params, rightGyro.externalForce, 240, 360);
    const leftSettled = settlePhysics(leftGyro.params, leftGyro.externalForce, 240, 360);

    for (const key of ALL_GRAVITY_OUTPUTS) {
      assert.ok(
        rightSettled[key] > 0.03,
        `expected gyro roll=+${rollDeg} ${key} > 0.03, got ${rightSettled[key]}`
      );
      assert.ok(
        leftSettled[key] < -0.03,
        `expected gyro roll=-${rollDeg} ${key} < -0.03, got ${leftSettled[key]}`
      );
    }
  }
});

test('rapid clockwise roll still creates an initial negative inertial lag before settling positive', () => {
  const engine = new Live2DPhysicsEngine();
  const base = createDefaultParams();
  engine.update(1 / 60, base, TEST_PHYSICS_CONFIG, false);

  const rolled = { ...base, ParamAngleZ: 25, ParamBodyAngleZ: 10 };
  const immediate = engine.update(1 / 60, rolled, TEST_PHYSICS_CONFIG, false);

  // Moving the roots rapidly toward +X creates an initial -X inertial kick.
  assert.ok(immediate.ParamHairSide1 < 0, `expected initial inertial lag < 0, got ${immediate.ParamHairSide1}`);
  assert.ok(immediate.ParamSkirtSway < 0, `expected initial skirt lag < 0, got ${immediate.ParamSkirtSway}`);
  assert.ok(immediate.ParamBustX < 0, `expected initial bust lag < 0, got ${immediate.ParamBustX}`);

  let settled = immediate;
  for (let i = 0; i < 240; i++) {
    settled = engine.update(1 / 60, rolled, TEST_PHYSICS_CONFIG, false);
  }
  // Once settled, static gravity pulls everything toward +X.
  assert.ok(settled.ParamHairSide1 > 0.3, `expected settled hair > 0.3, got ${settled.ParamHairSide1}`);
  assert.ok(settled.ParamSkirtSway > 0.25, `expected settled skirt > 0.25, got ${settled.ParamSkirtSway}`);
  assert.ok(settled.ParamBustX > 0.1, `expected settled bust > 0.1, got ${settled.ParamBustX}`);
});

test('fixed-substep pendulum stays consistent across 30/60/120 FPS and resists single-frame tracker spikes', () => {
  const runAtFps = (fps) => {
    const engine = new Live2DPhysicsEngine();
    const dt = 1 / fps;
    const base = createDefaultParams();
    engine.update(dt, base, TEST_PHYSICS_CONFIG, false);
    // Sudden whip to +30 deg, then stop and settle for 1.2s
    const turned = { ...base, ParamAngleX: 30, ParamAngleZ: 20 };
    let peakHair = 0;
    let peakAhoge = 0;
    let out = base;
    for (let i = 0; i < Math.round(0.2 * fps); i++) {
      out = engine.update(dt, turned, TEST_PHYSICS_CONFIG, false);
      peakHair = Math.max(peakHair, Math.abs(out.ParamHairSide2));
      peakAhoge = Math.max(peakAhoge, Math.abs(out.ParamAhoge));
    }
    for (let i = 0; i < Math.round(1.2 * fps); i++) {
      out = engine.update(dt, base, TEST_PHYSICS_CONFIG, false);
    }
    return { peakHair, peakAhoge, settledSide2: out.ParamHairSide2, settledAhoge: out.ParamAhoge };
  };

  const r30 = runAtFps(30);
  const r60 = runAtFps(60);
  const r120 = runAtFps(120);

  assert.ok(r30.peakHair <= 1.25 && r60.peakHair <= 1.25 && r120.peakHair <= 1.25);
  assert.ok(r30.peakAhoge <= 1.25 && r60.peakAhoge <= 1.25 && r120.peakAhoge <= 1.25);
  // After returning to neutral for 1.2s, hair & ahoge should settle cleanly without endless ringing
  assert.ok(Math.abs(r60.settledSide2) < 0.2, `expected settled side hair < 0.2, got ${r60.settledSide2}`);
  assert.ok(Math.abs(r60.settledAhoge) < 0.18, `expected settled ahoge < 0.18, got ${r60.settledAhoge}`);
  assert.ok(Math.abs(r30.settledSide2 - r120.settledSide2) < 0.08, `expected 30/120fps consistency`);
});

test('asymmetric breathing cycle stays C1-smooth in [0..1] with calm rest pause', () => {
  const engine = new Live2DPhysicsEngine();
  const base = createDefaultParams();
  const cfg = { ...TEST_PHYSICS_CONFIG, breathEnabled: true, breathAmp: 1.0, breathSpeed: 1.0 };
  let minB = Infinity;
  let maxB = -Infinity;
  let restFrames = 0;
  let prev = 0;
  for (let i = 0; i < 240; i++) {
    const out = engine.update(1 / 60, base, cfg, false);
    const b = out.ParamBreath;
    if (i > 0) {
      assert.ok(Math.abs(b - prev) < 0.04, `breathing step should be smooth, delta=${Math.abs(b - prev)}`);
    }
    prev = b;
    minB = Math.min(minB, b);
    maxB = Math.max(maxB, b);
    if (b === 0) restFrames++;
  }
  assert.equal(minB, 0);
  assert.ok(maxB > 0.98 && maxB <= 1.0);
  assert.ok(restFrames >= 15, `expected calm rest frames at bottom of breath, got ${restFrames}`);
});
