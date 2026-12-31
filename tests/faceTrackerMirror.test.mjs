import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioLipSyncEnvelope,
  WebcamFaceTracker,
  mapWebcamHeadAngles,
  mapWebcamStageTransform,
  matrixToEulerDeg,
} from '../src/engine/faceTracker.ts';
import { IPhoneVtsTracker, mapIphoneStageTransform } from '../src/engine/iphoneTracker.ts';
import {
  applyTrackedStageTransform,
  createDefaultTrackingConfig,
  mergeTrackingConfig,
} from '../src/types/live2d.ts';

/**
 * Build a 4x4 column-major rotation + translation matrix R = Rz(roll) * Ry(yaw) * Rx(pitch),
 * matching MediaPipe FaceLandmarker's OpenGL right-handed column-major layout
 * (+X image-right, +Y image-up, +Z toward camera).
 */
function buildColumnMajorTransform(yawDeg, pitchDeg, rollDeg, tx = 0, ty = 0, tz = -40) {
  const rad = Math.PI / 180;
  const x = pitchDeg * rad;
  const y = yawDeg * rad;
  const z = rollDeg * rad;
  const cx = Math.cos(x);
  const sx = Math.sin(x);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cz = Math.cos(z);
  const sz = Math.sin(z);

  const r00 = cz * cy;
  const r01 = cz * sy * sx - sz * cx;
  const r02 = cz * sy * cx + sz * sx;
  const r10 = sz * cy;
  const r11 = sz * sy * sx + cz * cx;
  const r12 = sz * sy * cx - cz * sx;
  const r20 = -sy;
  const r21 = cy * sx;
  const r22 = cy * cx;

  // Column-major: col 0, col 1, col 2, col 3
  return new Float32Array([
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    tx, ty, tz, 1,
  ]);
}

test('matrixToEulerDeg extracts ZYX Euler angles from MediaPipe column-major 4x4 matrices', () => {
  const m = buildColumnMajorTransform(-22, -15, 18, -1.5, 2.0, -45.0);
  const euler = matrixToEulerDeg(m);
  assert.ok(Math.abs(euler.yaw - -22) < 1e-4, `expected yaw -22, got ${euler.yaw}`);
  assert.ok(Math.abs(euler.pitch - -15) < 1e-4, `expected pitch -15, got ${euler.pitch}`);
  assert.ok(Math.abs(euler.roll - 18) < 1e-4, `expected roll 18, got ${euler.roll}`);

  // Singular gimbal-lock branches (yaw = +90 deg and -90 deg)
  for (const gimbalYaw of [90, -90]) {
    const singular = buildColumnMajorTransform(gimbalYaw, -25, 0);
    const sEuler = matrixToEulerDeg(singular);
    assert.ok(
      Math.abs(sEuler.yaw - gimbalYaw) < 1e-4,
      `expected singular yaw ${gimbalYaw}, got ${sEuler.yaw}`
    );
    assert.ok(
      Math.abs(sEuler.pitch - -25) < 1e-4,
      `expected singular pitch -25 at yaw=${gimbalYaw}, got ${sEuler.pitch}`
    );
    assert.equal(sEuler.roll, 0);
  }
});

test('mapWebcamHeadAngles keeps pitch up->up and aligns yaw/roll mirror parity', () => {
  const zeroCal = { yaw: 0, pitch: 0, roll: 0 };

  // In an unflipped webcam (+X image-right, +Y image-up, +Z toward camera):
  // - User looking UP (chin raised): nose tilts toward +Y => Rx(-15) => rawPitch = -15
  const lookUp = matrixToEulerDeg(buildColumnMajorTransform(0, -15, 0));
  // - User turning head toward SCREEN RIGHT: nose turns toward image-left (-X) => Ry(-20) => rawYaw = -20
  const turnRight = matrixToEulerDeg(buildColumnMajorTransform(-20, 0, 0));
  // - User tilting head toward SCREEN RIGHT (right shoulder): top tilts image-left (CCW) => Rz(+20) => rawRoll = +20
  const tiltRight = matrixToEulerDeg(buildColumnMajorTransform(0, 0, 20));

  // Mirror ON (mirror view: screen-right user motion -> screen-right avatar motion)
  const upMirror = mapWebcamHeadAngles(lookUp, zeroCal, 1, true);
  assert.ok(upMirror.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=true), got ${upMirror.pitchDeg}`);

  const rightMirror = mapWebcamHeadAngles(turnRight, zeroCal, 1, true);
  assert.ok(rightMirror.yawDeg > 20, `expected ParamAngleX > 0 when turning screen-right (mirror=true), got ${rightMirror.yawDeg}`);

  const tiltMirror = mapWebcamHeadAngles(tiltRight, zeroCal, 1, true);
  assert.ok(tiltMirror.rollDeg > 18, `expected ParamAngleZ > 0 when tilting screen-right (mirror=true), got ${tiltMirror.rollDeg}`);

  // Mirror OFF (anatomical/stage view: looking up stays up; yaw & roll flip to avatar's own right = screen left)
  const upDirect = mapWebcamHeadAngles(lookUp, zeroCal, 1, false);
  assert.ok(upDirect.pitchDeg > 15, `expected ParamAngleY > 0 when looking up (mirror=false), got ${upDirect.pitchDeg}`);

  const rightDirect = mapWebcamHeadAngles(turnRight, zeroCal, 1, false);
  assert.ok(rightDirect.yawDeg < -20, `expected ParamAngleX < 0 when turning screen-right (mirror=false), got ${rightDirect.yawDeg}`);

  const tiltDirect = mapWebcamHeadAngles(tiltRight, zeroCal, 1, false);
  assert.ok(tiltDirect.rollDeg < -18, `expected ParamAngleZ < 0 when tilting screen-right (mirror=false), got ${tiltDirect.rollDeg}`);

  // Non-zero calibration stays centered at 0 across mirror toggles and preserves relative deltas
  const neutralPose = matrixToEulerDeg(buildColumnMajorTransform(-4, 6.7, 3));
  for (const mirror of [true, false]) {
    const atNeutral = mapWebcamHeadAngles(neutralPose, neutralPose, 1.15, mirror);
    assert.ok(Math.abs(atNeutral.yawDeg) < 1e-6);
    assert.ok(Math.abs(atNeutral.pitchDeg) < 1e-6);
    assert.ok(Math.abs(atNeutral.rollDeg) < 1e-6);

    const lookedUpFromNeutral = mapWebcamHeadAngles(
      matrixToEulerDeg(buildColumnMajorTransform(-4, -8.3, 3)),
      neutralPose,
      1,
      mirror
    );
    assert.ok(
      lookedUpFromNeutral.pitchDeg > 18,
      `expected calibrated look-up > 0 (mirror=${mirror}), got ${lookedUpFromNeutral.pitchDeg}`
    );
  }
});

test('WebcamFaceTracker.step aligns head X/Y/Z, eye blink, eye gaze, and mouth X across mirror modes', () => {
  function runFrame(mirror) {
    const tracker = new WebcamFaceTracker();
    // User facing screen: turns head screen-right (Ry -20), looks up (Rx -15),
    // tilts head toward right shoulder (Rz +15), winks right eye, glances right, shifts mouth right.
    const matrixData = buildColumnMajorTransform(-20, -15, 15);
    const categories = [
      { categoryName: 'eyeBlinkRight', score: 0.9 },
      { categoryName: 'eyeBlinkLeft', score: 0.0 },
      { categoryName: 'eyeLookOutRight', score: 0.6 },
      { categoryName: 'eyeLookInLeft', score: 0.6 },
      { categoryName: 'mouthRight', score: 0.7 },
      { categoryName: 'mouthLeft', score: 0.0 },
      { categoryName: 'browOuterUpRight', score: 0.8 },
      { categoryName: 'browOuterUpLeft', score: 0.0 },
    ];
    tracker.running = true;
    tracker.video = { readyState: 4, currentTime: 1.0 };
    tracker.landmarker = {
      detectForVideo: () => ({
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: matrixData }],
      }),
    };

    const cfg = createDefaultTrackingConfig({
      mode: 'webcam',
      mirror,
      headSensitivity: 1,
      eyeSensitivity: 1,
      mouthSensitivity: 1,
    });
    return tracker.step(cfg);
  }

  const mirrored = runFrame(true);
  assert.ok(mirrored.params, 'expected tracked params');
  assert.ok(mirrored.params.ParamAngleX > 0, `mirror=true yaw should turn screen-right, got ${mirrored.params.ParamAngleX}`);
  assert.ok(mirrored.params.ParamAngleY > 0, `mirror=true pitch should look up, got ${mirrored.params.ParamAngleY}`);
  assert.ok(mirrored.params.ParamAngleZ > 0, `mirror=true roll should tilt screen-right, got ${mirrored.params.ParamAngleZ}`);
  assert.ok(mirrored.params.ParamBodyAngleX > 0);
  assert.ok(mirrored.params.ParamBodyAngleY > 0);
  assert.ok(mirrored.params.ParamBodyAngleZ > 0);
  assert.ok(mirrored.params.ParamEyeLOpen < 0.2 && mirrored.params.ParamEyeROpen > 0.9, 'mirror=true right wink closes screen-right eye (EyeL)');
  assert.ok(mirrored.params.ParamEyeBallX > 0.5, `mirror=true right gaze should look screen-right, got ${mirrored.params.ParamEyeBallX}`);
  assert.ok(mirrored.params.ParamMouthX > 0.5, `mirror=true right mouth should shift screen-right, got ${mirrored.params.ParamMouthX}`);
  assert.ok(mirrored.params.ParamBrowLY > mirrored.params.ParamBrowRY, 'mirror=true right brow raises screen-right brow (BrowL)');

  const direct = runFrame(false);
  assert.ok(direct.params, 'expected tracked params');
  assert.ok(direct.params.ParamAngleX < 0, `mirror=false yaw should turn screen-left, got ${direct.params.ParamAngleX}`);
  assert.ok(direct.params.ParamAngleY > 0, `mirror=false pitch should still look up, got ${direct.params.ParamAngleY}`);
  assert.ok(direct.params.ParamAngleZ < 0, `mirror=false roll should tilt screen-left, got ${direct.params.ParamAngleZ}`);
  assert.ok(direct.params.ParamEyeROpen < 0.2 && direct.params.ParamEyeLOpen > 0.9, 'mirror=false right wink closes avatar right eye (EyeR)');
  assert.ok(direct.params.ParamEyeBallX < -0.5, `mirror=false right gaze should look screen-left, got ${direct.params.ParamEyeBallX}`);
  assert.ok(direct.params.ParamMouthX < -0.5, `mirror=false right mouth should shift screen-left, got ${direct.params.ParamMouthX}`);
  assert.ok(direct.params.ParamBrowRY > direct.params.ParamBrowLY, 'mirror=false right brow raises avatar right brow (BrowR)');
});

test('WebcamFaceTracker.calibrateNeutral keeps neutral centered across mirror toggle', () => {
  const tracker = new WebcamFaceTracker();
  const neutralMatrix = buildColumnMajorTransform(-5, 7, 4);
  let frameTime = 1.0;
  let activeMatrix = neutralMatrix;
  tracker.running = true;
  tracker.video = {
    readyState: 4,
    get currentTime() {
      return frameTime;
    },
  };
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: activeMatrix }],
    }),
  };

  const mirrorOn = createDefaultTrackingConfig({ mode: 'webcam', mirror: true, headSensitivity: 1 });
  const mirrorOff = createDefaultTrackingConfig({ mode: 'webcam', mirror: false, headSensitivity: 1 });

  tracker.step(mirrorOn);
  tracker.calibrateNeutral();
  tracker.filters.clear();

  frameTime = 2.0;
  const zeroMirror = tracker.step(mirrorOn);
  assert.ok(Math.abs(zeroMirror.telemetry.headYaw) < 1e-6);
  assert.ok(Math.abs(zeroMirror.telemetry.headPitch) < 1e-6);
  assert.ok(Math.abs(zeroMirror.telemetry.headRoll) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleX) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleY) < 1e-6);
  assert.ok(Math.abs(zeroMirror.params.ParamAngleZ) < 1e-6);

  frameTime = 3.0;
  const zeroDirect = tracker.step(mirrorOff);
  assert.ok(Math.abs(zeroDirect.telemetry.headYaw) < 1e-6);
  assert.ok(Math.abs(zeroDirect.telemetry.headPitch) < 1e-6);
  assert.ok(Math.abs(zeroDirect.telemetry.headRoll) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleX) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleY) < 1e-6);
  assert.ok(Math.abs(zeroDirect.params.ParamAngleZ) < 1e-6);

  // Looking up relative to calibrated posture stays positive regardless of mirror
  activeMatrix = buildColumnMajorTransform(-5, -8, 4);
  frameTime = 4.0;
  const upMirror = tracker.step(mirrorOn);
  assert.ok(upMirror.telemetry.headPitch > 15, `expected calibrated pitch up > 0, got ${upMirror.telemetry.headPitch}`);
  assert.ok(upMirror.params.ParamAngleY > 0, `expected smoothed calibrated ParamAngleY > 0, got ${upMirror.params.ParamAngleY}`);
});

test('IPhoneVtsTracker.step aligns gaze and mouth lateral direction with head mirror mode', () => {
  function runIphoneFrame(mirror) {
    const tracker = new IPhoneVtsTracker();
    tracker.status = { ...tracker.getStatus(), connected: true, receiving: true };
    tracker.lastPacketMs = performance.now();
    // VTS iOS convention: user turning/tilting right sends negative Rotation.x / Rotation.z;
    // looking up sends positive Rotation.y; ARKit anatomical-right gaze/mouth blendshapes are positive.
    tracker.latestPacket = {
      timestamp: Date.now(),
      hotkey: -1,
      faceFound: true,
      rotation: { x: -20, y: 15, z: -15 },
      position: { x: -2, y: 0, z: 0 },
      eyeLeft: { x: 0, y: 0, z: 0 },
      eyeRight: { x: 0, y: 0, z: 0 },
      blendShapes: {
        eyeBlinkRight: 0.9,
        eyeBlinkLeft: 0.0,
        eyeLookOutRight: 0.6,
        eyeLookInLeft: 0.6,
        mouthRight: 0.7,
        mouthLeft: 0.0,
      },
      pps: 60,
    };
    const cfg = createDefaultTrackingConfig({
      mode: 'webcam',
      mirror,
      headSensitivity: 1,
      eyeSensitivity: 1,
      mouthSensitivity: 1,
    });
    return tracker.step(cfg);
  }

  const mirrored = runIphoneFrame(true);
  assert.ok(mirrored.params);
  assert.ok(mirrored.params.ParamAngleX > 0);
  assert.ok(mirrored.params.ParamAngleY > 0);
  assert.ok(mirrored.params.ParamAngleZ > 0);
  assert.ok(mirrored.params.ParamEyeLOpen < 0.2 && mirrored.params.ParamEyeROpen > 0.9);
  assert.ok(mirrored.params.ParamEyeBallX > 0.5, `mirror=true iPhone gaze should look screen-right, got ${mirrored.params.ParamEyeBallX}`);
  assert.ok(mirrored.params.ParamMouthX > 0.5, `mirror=true iPhone mouth should shift screen-right, got ${mirrored.params.ParamMouthX}`);

  const direct = runIphoneFrame(false);
  assert.ok(direct.params);
  assert.ok(direct.params.ParamAngleX < 0);
  assert.ok(direct.params.ParamAngleY > 0);
  assert.ok(direct.params.ParamAngleZ < 0);
  assert.ok(direct.params.ParamEyeROpen < 0.2 && direct.params.ParamEyeLOpen > 0.9);
  assert.ok(direct.params.ParamEyeBallX < -0.5, `mirror=false iPhone gaze should look screen-left, got ${direct.params.ParamEyeBallX}`);
  assert.ok(direct.params.ParamMouthX < -0.5, `mirror=false iPhone mouth should shift screen-left, got ${direct.params.ParamMouthX}`);
});

test('applyTrackedStageTransform zooms around current framing center and adds relative pan', () => {
  // User zoomed in on head (zoom=1.8, panY=-0.5): model point at screen center is p = -pan/zoom
  const base = { zoom: 1.8, panX: 0.2, panY: -0.5 };
  const centerModelX = -base.panX / base.zoom;
  const centerModelY = -base.panY / base.zoom;

  const zoomed = applyTrackedStageTransform(base, { panX: 0.15, panY: -0.1, scale: 1.25 });
  assert.ok(Math.abs(zoomed.zoom - 2.25) < 1e-6);
  // That same model point should now sit exactly at the tracked pan offset (+0.15, -0.1)
  const newScreenX = centerModelX * zoomed.zoom + zoomed.panX;
  const newScreenY = centerModelY * zoomed.zoom + zoomed.panY;
  assert.ok(Math.abs(newScreenX - 0.15) < 1e-6, `expected center to shift to 0.15, got ${newScreenX}`);
  assert.ok(Math.abs(newScreenY - -0.1) < 1e-6, `expected center to shift to -0.1, got ${newScreenY}`);

  // Neutral transform returns base untouched
  assert.equal(applyTrackedStageTransform(base, { panX: 0, panY: 0, scale: 1 }), base);
});

test('WebcamFaceTracker tracks 3D depth zoom and XY translation with calibration and sensitivity controls', () => {
  const tracker = new WebcamFaceTracker();
  let frameTime = 1.0;
  let activeMatrix = buildColumnMajorTransform(0, 0, 0, 0, 0, -50);
  let activeLm = [{ x: 0.5, y: 0.5, z: 0 }];
  tracker.running = true;
  tracker.video = {
    readyState: 4,
    get currentTime() {
      return frameTime;
    },
  };
  tracker.landmarker = {
    detectForVideo: () => ({
      faceLandmarks: [activeLm],
      faceBlendshapes: [{ categories: [] }],
      facialTransformationMatrixes: [{ rows: 4, columns: 4, data: activeMatrix }],
    }),
  };

  const cfg = createDefaultTrackingConfig({
    mode: 'webcam',
    mirror: true,
    positionTracking: true,
    positionSensitivity: 1.0,
    zoomSensitivity: 1.0,
  });

  // Frame 1: auto-calibrates neutral at (0.5, 0.5, depth=50)
  const f1 = tracker.step(cfg);
  assert.ok(f1.stageTransform);
  assert.ok(Math.abs(f1.stageTransform.panX) < 1e-5);
  assert.ok(Math.abs(f1.stageTransform.panY) < 1e-5);
  assert.ok(Math.abs(f1.stageTransform.scale - 1) < 1e-5);

  // Frame 2+: lean closer (tz=-35 -> depth 35), move screen-right (unflipped x=0.35), move up (y=0.40)
  activeMatrix = buildColumnMajorTransform(0, 0, 0, 0, 0, -35);
  activeLm = [{ x: 0.35, y: 0.4, z: 0 }];
  for (let i = 0; i < 12; i++) {
    frameTime += 0.033;
    tracker.step(cfg);
  }
  frameTime += 0.033;
  const f2 = tracker.step(cfg);
  assert.ok(f2.stageTransform.scale > 1.05, `expected scale > 1.05 when leaning closer, got ${f2.stageTransform.scale}`);
  assert.ok(f2.stageTransform.panX > 0.05, `expected panX > 0.05 when leaning right (mirror=true), got ${f2.stageTransform.panX}`);
  assert.ok(f2.stageTransform.panY > 0.03, `expected panY > 0.03 when moving up, got ${f2.stageTransform.panY}`);

  // Frame 3+: move farther (tz=-70 -> depth 70)
  activeMatrix = buildColumnMajorTransform(0, 0, 0, 0, 0, -70);
  activeLm = [{ x: 0.65, y: 0.6, z: 0 }];
  for (let i = 0; i < 30; i++) {
    frameTime += 0.033;
    tracker.step(cfg);
  }
  frameTime += 0.033;
  const f3 = tracker.step(cfg);
  assert.ok(f3.stageTransform.scale < 0.9, `expected scale < 0.9 when moving farther, got ${f3.stageTransform.scale}`);
  assert.ok(f3.stageTransform.panX < -0.05, `expected panX < 0 when leaning left (mirror=true), got ${f3.stageTransform.panX}`);
  assert.ok(f3.stageTransform.panY < -0.03, `expected panY < 0 when moving down, got ${f3.stageTransform.panY}`);

  // Calibrate resets current position & depth to neutral (0, 0, 1)
  tracker.calibrateNeutral();
  tracker.stageFilters = { panX: null, panY: null, scale: null };
  frameTime += 0.033;
  const fCal = tracker.step(cfg);
  assert.ok(Math.abs(fCal.stageTransform.panX) < 1e-5);
  assert.ok(Math.abs(fCal.stageTransform.panY) < 1e-5);
  assert.ok(Math.abs(fCal.stageTransform.scale - 1) < 1e-5);

  // Pure mapping checks: disabled toggle and independent sensitivity sliders
  const disabled = mapWebcamStageTransform({
    rawPosX: 0.2,
    rawPosY: 0.2,
    rawDepth: 30,
    calPosX: 0.5,
    calPosY: 0.5,
    calDepth: 50,
    mirror: true,
    positionTracking: false,
    positionSensitivity: 1,
    zoomSensitivity: 1,
  });
  assert.deepEqual(disabled, { panX: 0, panY: 0, scale: 1 });

  const zoomOnly = mapWebcamStageTransform({
    rawPosX: 0.3,
    rawPosY: 0.3,
    rawDepth: 35,
    calPosX: 0.5,
    calPosY: 0.5,
    calDepth: 50,
    mirror: true,
    positionTracking: true,
    positionSensitivity: 0,
    zoomSensitivity: 1,
  });
  assert.equal(zoomOnly.panX, 0);
  assert.equal(zoomOnly.panY, 0);
  assert.ok(zoomOnly.scale > 1.3);
});

test('IPhoneVtsTracker tracks depth zoom and XY translation and mergeTrackingConfig preserves new fields', () => {
  const mappedCloser = mapIphoneStageTransform({
    rawPosX: -4,
    rawPosY: 3,
    rawPosZ: -12,
    calPosX: 0,
    calPosY: 0,
    calPosZ: -20,
    mirror: true,
    positionTracking: true,
    positionSensitivity: 1,
    zoomSensitivity: 1,
  });
  assert.ok(mappedCloser.panX > 0.1, `expected right shift > 0, got ${mappedCloser.panX}`);
  assert.ok(mappedCloser.panY > 0.1, `expected up shift > 0, got ${mappedCloser.panY}`);
  assert.ok(mappedCloser.scale > 1.4, `expected closer scale > 1.4, got ${mappedCloser.scale}`);

  const merged = mergeTrackingConfig(createDefaultTrackingConfig(), {
    positionTracking: false,
    positionSensitivity: 1.5,
    zoomSensitivity: 0.6,
  });
  assert.equal(merged.positionTracking, false);
  assert.equal(merged.positionSensitivity, 1.5);
  assert.equal(merged.zoomSensitivity, 0.6);
});

test('WebcamFaceTracker falls back to background VideoFrame when <video> stalls and enforces monotonic timestamps', () => {
  const tracker = new WebcamFaceTracker();
  const seenTs = [];
  const seenSources = [];
  let closedCount = 0;

  const fakeCanvas = { width: 640, height: 480 };
  const fakeCtx = { drawImage: () => {} };
  const matrixData = buildColumnMajorTransform(-12, -8, 6);

  tracker.running = true;
  tracker.video = { readyState: 4, currentTime: 1.0 }; // frozen currentTime (as in minimized/hidden Chromium)
  tracker.bgFrameCanvas = fakeCanvas;
  tracker.bgFrameCtx = fakeCtx;
  tracker.landmarker = {
    detectForVideo: (src, ts) => {
      seenSources.push(src);
      seenTs.push(ts);
      return {
        faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]],
        faceBlendshapes: [{ categories: [{ categoryName: 'jawOpen', score: 0.5 }] }],
        facialTransformationMatrixes: [{ rows: 4, columns: 4, data: matrixData }],
      };
    },
  };

  const cfg = createDefaultTrackingConfig({ mode: 'webcam', mirror: true });

  // First call in foreground consumes <video>
  const first = tracker.step(cfg);
  assert.ok(first.telemetry.faceDetected);
  assert.equal(seenSources[0], tracker.video);

  // Foreground call while <video> has not advanced yet must NOT consume background VideoFrame (zero foreground overhead)
  tracker.lastVideoAdvanceMs = performance.now() - 300;
  tracker.pendingTrackFrame = {
    displayWidth: 640,
    displayHeight: 480,
    close() {
      closedCount++;
    },
  };
  tracker.step(cfg);
  assert.equal(seenSources.length, 1, 'foreground step must not copy VideoFrame onto 2D canvas');
  assert.equal(closedCount, 0);

  // Background call while <video>.currentTime is frozen (stalled >=220ms) consumes pending VideoFrame cleanly
  const second = tracker.step(cfg, { backgroundMode: true });
  assert.ok(second.telemetry.faceDetected);
  assert.equal(seenSources[1], fakeCanvas);
  assert.equal(closedCount, 1, 'consumed VideoFrame must be closed immediately');
  assert.ok(seenTs[1] > seenTs[0], `expected strictly increasing detect timestamps, got ${seenTs[0]} -> ${seenTs[1]}`);
});

test('AudioLipSyncEnvelope produces smooth, chatter-free, frame-rate-independent S-curve lip sync', () => {
  const env = new AudioLipSyncEnvelope();
  const dt = 1 / 60;

  // 1. Quiet ambient noise stays strictly closed at 0
  for (let i = 0; i < 60; i++) {
    const s = env.step(0.008, dt, { sensitivity: 1.15, smoothing: 0.35, spectralWarmth: 0.5 });
    assert.equal(s.open, 0);
    assert.equal(s.funnel, 0);
    assert.equal(s.formOffset, 0);
  }

  // 2. Sudden speech onset rises smoothly (C1 S-curve: soft first frame, no harsh snap, bounded <= 0.92)
  const attackCurve = [];
  for (let i = 0; i < 30; i++) {
    const s = env.step(0.13, dt, { sensitivity: 1.15, smoothing: 0.35, spectralWarmth: 0.78 });
    attackCurve.push(s.open);
    assert.ok(s.open >= 0 && s.open <= 0.92);
  }
  assert.ok(attackCurve[0] < 0.12, `first 16ms onset should start gently, got ${attackCurve[0]}`);
  assert.ok(attackCurve[15] > 0.5 && attackCurve[15] < 0.9, `mid-utterance opening should be expressive, got ${attackCurve[15]}`);
  // Verify monotonic smooth rise without overshoot oscillations
  for (let i = 1; i < attackCurve.length; i++) {
    assert.ok(
      attackCurve[i] >= attackCurve[i - 1] - 1e-4,
      `step response should not oscillate/overshoot at frame ${i}: ${attackCurve[i - 1]} -> ${attackCurve[i]}`
    );
  }

  // 3. Brief 33ms micro-dip inside a word does not slam the mouth shut
  const beforeDip = attackCurve[attackCurve.length - 1];
  const dip1 = env.step(0.005, dt, { sensitivity: 1.15, smoothing: 0.35, spectralWarmth: 0.78 });
  const dip2 = env.step(0.005, dt, { sensitivity: 1.15, smoothing: 0.35, spectralWarmth: 0.78 });
  assert.ok(dip2.open > beforeDip * 0.7, `micro-dip should stay smoothly bridged, got ${dip2.open} vs ${beforeDip}`);
  assert.ok(dip1.funnel > 0, 'warm vowel during speech should produce gentle funnel co-articulation');

  // 4. Silence glides softly back down to strictly 0 without snapping or negative bounce
  const releaseCurve = [];
  for (let i = 0; i < 90; i++) {
    const s = env.step(0.004, dt, { sensitivity: 1.15, smoothing: 0.35, spectralWarmth: 0.5 });
    releaseCurve.push(s.open);
    assert.ok(s.open >= 0);
  }
  assert.ok(releaseCurve[5] > 0.3, `release should glide gently instead of snapping shut, got ${releaseCurve[5]}`);
  assert.equal(releaseCurve[releaseCurve.length - 1], 0, 'silence should settle cleanly to 0');

  // 5. Frame-rate independence: 30fps, 50fps (background worker), and 120fps track the same curve
  const simulate = (fps) => {
    const e = new AudioLipSyncEnvelope();
    const stepDt = 1 / fps;
    const steps = Math.round(0.25 * fps);
    let last = 0;
    for (let i = 0; i < steps; i++) {
      last = e.step(0.14, stepDt, { sensitivity: 1.0, smoothing: 0.35 }).open;
    }
    return last;
  };
  const v30 = simulate(30);
  const v50 = simulate(50);
  const v120 = simulate(120);
  assert.ok(Math.abs(v30 - v120) < 0.05, `expected frame-rate consistency (30fps=${v30}, 120fps=${v120})`);
  assert.ok(Math.abs(v50 - v120) < 0.03, `expected background 50fps consistency (50fps=${v50}, 120fps=${v120})`);
});
