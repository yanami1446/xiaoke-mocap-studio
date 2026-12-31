import type { FaceLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import type {
  FaceTrackingConfig,
  ParamId,
  ParamValues,
  TrackedStageTransform,
  TrackingTelemetry,
} from '../types/live2d.ts';
import { OneEuroFilter } from './bezierWarp.ts';
import { computeEyeAndGazeParams } from './petFaceCompensation.ts';

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  mouthOpen: number;
  gazeX?: number;
  gazeY?: number;
  blinkL?: number;
  blinkR?: number;
  posX?: number;
  posY?: number;
  depth?: number;
  browInnerUp?: number;
  browOuterUpL?: number;
  browOuterUpR?: number;
  lipCornerDrop?: number;
}

const WASM_LOCAL = './mediapipe/wasm';
const MODEL_LOCAL = './mediapipe/face_landmarker.task';
const POSE_MODEL_LOCAL = './mediapipe/pose_landmarker_lite.task';
const REST_ARM_OUTWARD_RAD = 0.32; // ~18 deg natural A-pose outward angle from straight down

interface CoarsePoseSignals {
  detected: boolean;
  armL: number;
  armR: number;
  elbowL: number;
  elbowR: number;
  shoulderRollDeg: number;
}

/**
 * Computes coarse 2D upper-arm elevation & elbow flexion angles from MediaPipe Pose landmarks
 * (11/12 shoulders, 13/14 elbows, 15/16 wrists) in unflipped webcam image coordinates (+X right, +Y down).
 */
export function extractCoarseArmPose(
  landmarks: readonly { x: number; y: number; z: number; visibility?: number }[] | null | undefined,
  mirror: boolean
): CoarsePoseSignals {
  const zero: CoarsePoseSignals = { detected: false, armL: 0, armR: 0, elbowL: 0, elbowR: 0, shoulderRollDeg: 0 };
  if (!landmarks || landmarks.length < 17) return zero;
  const vis = (idx: number) => landmarks[idx]?.visibility ?? 1;
  const shL = landmarks[11];
  const shR = landmarks[12];
  if (!shL || !shR || vis(11) < 0.42 || vis(12) < 0.42) return zero;

  // Shoulder roll angle in screen space
  const sdx = shL.x - shR.x; // positive in unflipped front-facing webcam (person's left shoulder is screen right)
  const sdy = shL.y - shR.y;
  const rawRollDeg = clamp((Math.atan2(sdy, Math.abs(sdx) > 1e-4 ? sdx : 1e-4) * 180) / Math.PI, -22, 22);
  const shoulderRollDeg = mirror ? -rawRollDeg : rawRollDeg;

  const solveOneArm = (shIdx: number, elIdx: number, wrIdx: number, outwardSign: number) => {
    // Require clear elbow visibility inside the frame so desk-cropped elbows don't cause shoulder jitter
    if (vis(elIdx) < 0.62) return { arm: 0, elbow: 0, ok: false };
    const sh = landmarks[shIdx];
    const el = landmarks[elIdx];
    if (el.y > 0.96 || el.x < 0.02 || el.x > 0.98) return { arm: 0, elbow: 0, ok: false };
    const ux = (el.x - sh.x) * outwardSign; // + outward
    const uy = el.y - sh.y;                 // + downward
    const uLen = Math.hypot(ux, uy);
    if (uLen < 0.03) return { arm: 0, elbow: 0, ok: false };

    // Elevation angle outward from straight down, clamped to natural seated range
    const rawElev = Math.atan2(ux, uy);
    const arm = clamp((rawElev - REST_ARM_OUTWARD_RAD) * 0.72, -0.24, 1.15);

    let elbow = 0;
    if (vis(wrIdx) >= 0.38) {
      const wr = landmarks[wrIdx];
      const fx = (wr.x - el.x) * outwardSign;
      const fy = wr.y - el.y;
      const fLen = Math.hypot(fx, fy);
      if (fLen >= 0.02) {
        // Signed bend from upper arm direction (ux, uy) to forearm (fx, fy).
        // Bending forearm inward/upward toward face yields positive elbow flexion!
        const cross = ux * fy - uy * fx;
        const dot = ux * fx + uy * fy;
        const bend = Math.atan2(-cross, dot);
        elbow = clamp(bend, -0.28, 1.55);
      }
    }
    return { arm, elbow, ok: true };
  };

  // In raw (unflipped) webcam image of a person facing camera:
  // User's anatomical LEFT arm (11->13->15) is on image RIGHT (+X outward)
  // User's anatomical RIGHT arm (12->14->16) is on image LEFT (-X outward)
  const rawLeft = solveOneArm(11, 13, 15, +1);
  const rawRight = solveOneArm(12, 14, 16, -1);

  // When mirror=true, user's anatomical RIGHT arm (on screen left) drives character's RIGHT arm (viewer-left, arm_R),
  // Wait: in mirrored selfie preview, user raises their RIGHT hand -> appears on screen RIGHT (viewer-right = character's arm_L)!
  // Let's match the exact mirror convention used by EyeL/EyeR in faceTracker.ts:
  // mirror=true -> viewer-right (character L) follows user's anatomical RIGHT (12->14->16).
  // mirror=false -> viewer-right (character L) follows user's anatomical LEFT (11->13->15).
  const armL = mirror ? rawRight.arm : rawLeft.arm;
  const armR = mirror ? rawLeft.arm : rawRight.arm;
  const elbowL = mirror ? rawRight.elbow : rawLeft.elbow;
  const elbowR = mirror ? rawLeft.elbow : rawRight.elbow;

  return {
    detected: rawLeft.ok || rawRight.ok,
    armL,
    armR,
    elbowL,
    elbowR,
    shoulderRollDeg,
  };
}

interface VideoFrameLike {
  displayWidth?: number;
  displayHeight?: number;
  codedWidth?: number;
  codedHeight?: number;
  close(): void;
}

interface MediaStreamTrackProcessorLike {
  readable: ReadableStream<VideoFrameLike>;
}

type MediaStreamTrackProcessorCtor = new (init: {
  track: MediaStreamTrack;
  maxBufferSize?: number;
}) => MediaStreamTrackProcessorLike;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Extract ZYX Euler angles (in degrees) from MediaPipe's 4x4 column-major
 * facial transformation matrix (+X image-right, +Y image-up, +Z toward camera).
 */
export function matrixToEulerDeg(
  m: Float32Array | number[]
): { yaw: number; pitch: number; roll: number } {
  // Column-major 4x4 layout: element (row, col) lives at m[col * 4 + row].
  const r00 = m[0];
  const r10 = m[1];
  const r20 = m[2];
  const r11 = m[5];
  const r21 = m[6];
  const r12 = m[9];
  const r22 = m[10];

  const sy = Math.sqrt(r00 * r00 + r10 * r10);
  const singular = sy < 1e-6;
  let pitch: number;
  let yaw: number;
  let roll: number;

  if (!singular) {
    pitch = Math.atan2(r21, r22);
    yaw = Math.atan2(-r20, sy);
    roll = Math.atan2(r10, r00);
  } else {
    pitch = Math.atan2(-r12, r11);
    yaw = Math.atan2(-r20, sy);
    roll = 0;
  }

  const rad2deg = 180 / Math.PI;
  return { yaw: yaw * rad2deg, pitch: pitch * rad2deg, roll: roll * rad2deg };
}

export interface WebcamHeadAngles {
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

/**
 * Maps calibrated MediaPipe Euler angles (deg, unflipped webcam frame, OpenGL +X right / +Y up / +Z out)
 * to Live2D head parameters (+X screen-right, +Y up, +Z clockwise/screen-right tilt).
 */
export function mapWebcamHeadAngles(
  raw: { yaw: number; pitch: number; roll: number },
  calibration: { yaw: number; pitch: number; roll: number },
  headSensitivity: number,
  mirror: boolean
): WebcamHeadAngles {
  // Unflipped raw camera: turning head screen-right yields rawYaw < 0, while tilting head
  // toward right shoulder (top toward image-left / CCW in +Y-up space) yields rawRoll > 0.
  const mirrorSign = mirror ? -1 : 1;
  const screenRightSign = mirror ? 1 : -1;
  return {
    yawDeg: clamp((raw.yaw - calibration.yaw) * 1.18 * headSensitivity * mirrorSign, -30, 30),
    pitchDeg: clamp(-(raw.pitch - calibration.pitch) * 1.28 * headSensitivity, -30, 30),
    rollDeg: clamp((raw.roll - calibration.roll) * 1.08 * headSensitivity * screenRightSign, -30, 30),
  };
}

/**
 * Extracts a rotation-stable normalized face center (0..1 image coords) from MediaPipe landmarks.
 * Uses symmetric cheek/forehead/chin landmarks when the full 468/478 mesh is present so pure
 * head yaw/pitch causes far less drift than the protruding nose tip alone.
 */
export function extractWebcamFaceCenter(
  landmarks: readonly { x: number; y: number; z: number }[]
): { x: number; y: number } {
  if (landmarks.length > 454) {
    const l = landmarks[234];
    const r = landmarks[454];
    const top = landmarks[10];
    const bot = landmarks[152];
    if (l && r && top && bot) {
      return {
        x: (l.x + r.x + top.x + bot.x) * 0.25,
        y: (l.y + r.y + top.y + bot.y) * 0.25,
      };
    }
  }
  const fallback = landmarks[1] ?? landmarks[0];
  return fallback ? { x: fallback.x, y: fallback.y } : { x: 0.5, y: 0.5 };
}

/**
 * Extracts positive camera-to-face depth from MediaPipe's 4x4 column-major facial transformation
 * matrix (`|m[14]|`, in cm, yaw/pitch-invariant) with a vertical landmark-span fallback.
 */
export function extractWebcamFaceDepth(
  matrixData: Float32Array | number[] | null | undefined,
  landmarks: readonly { x: number; y: number; z: number }[]
): number {
  if (matrixData && matrixData.length >= 15) {
    const tz = matrixData[14];
    if (Number.isFinite(tz) && Math.abs(tz) > 1e-3) {
      return Math.abs(tz);
    }
  }
  if (landmarks.length > 152 && landmarks[10] && landmarks[152]) {
    const span = Math.hypot(landmarks[10].x - landmarks[152].x, landmarks[10].y - landmarks[152].y);
    if (span > 1e-3) {
      return 1 / span;
    }
  }
  return 50;
}

export interface WebcamStageTransformInput {
  rawPosX: number;
  rawPosY: number;
  rawDepth: number;
  calPosX: number;
  calPosY: number;
  calDepth: number;
  mirror: boolean;
  positionTracking: boolean;
  positionSensitivity: number;
  zoomSensitivity: number;
}

/**
 * Maps calibrated webcam face position & depth to relative stage clip-space translation and scale.
 */
export function mapWebcamStageTransform(input: WebcamStageTransformInput): TrackedStageTransform {
  if (!input.positionTracking) {
    return { panX: 0, panY: 0, scale: 1 };
  }
  const posSens = clamp(input.positionSensitivity, 0, 2);
  const zoomSens = clamp(input.zoomSensitivity, 0, 2);
  const posDeltaX = (input.rawPosX - input.calPosX) * (input.mirror ? -1 : 1);
  const posDeltaY = input.calPosY - input.rawPosY;
  const panX = clamp(posDeltaX * 1.45 * posSens, -0.75, 0.75);
  const panY = clamp(posDeltaY * 1.25 * posSens, -0.55, 0.55);

  const safeCalDepth = input.calDepth > 1e-3 ? input.calDepth : input.rawDepth;
  const rawRatio =
    safeCalDepth > 1e-3 && input.rawDepth > 1e-3
      ? clamp(safeCalDepth / input.rawDepth, 0.45, 2.2)
      : 1;
  const scale = zoomSens > 1e-4 ? clamp(Math.pow(rawRatio, zoomSens), 0.55, 1.85) : 1;

  return { panX, panY, scale };
}

/**
 * Commercial VBridger-style ARKit 52 Blendshape Tracker powered by MediaPipe + One-Euro Filters.
 */
export class WebcamFaceTracker {
  private landmarker: FaceLandmarker | null = null;
  private poseLandmarker: PoseLandmarker | null = null;
  private poseStepCounter = 0;
  private lastCoarsePose: CoarsePoseSignals = {
    detected: false,
    armL: 0,
    armR: 0,
    elbowL: 0,
    elbowR: 0,
    shoulderRollDeg: 0,
  };
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private running = false;
  private sessionSeq = 0;
  private lastVideoTime = -1;
  private lastVideoAdvanceMs = 0;
  private lastDetectTs = 0;
  private lastPoseDetectTs = 0;
  private trackFrameReader: ReadableStreamDefaultReader<VideoFrameLike> | null = null;
  private pendingTrackFrame: VideoFrameLike | null = null;
  private bgFrameCanvas: HTMLCanvasElement | null = null;
  private bgFrameCtx: CanvasRenderingContext2D | null = null;
  private lastStepMs = performance.now();
  private frameCounter = 0;
  private fpsTimestamp = performance.now();
  private currentFps = 0;

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, mouthOpen: 0 };
  private hasAutoPosCal = false;
  private lastRawPose: {
    yaw: number;
    pitch: number;
    roll: number;
    mouthOpen: number;
    gazeX: number;
    gazeY: number;
    blinkL: number;
    blinkR: number;
    posX: number;
    posY: number;
    depth: number;
    browInnerUp: number;
    browOuterUpL: number;
    browOuterUpR: number;
    lipCornerDrop: number;
  } = {
    yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, gazeX: 0, gazeY: 0,
    blinkL: 0, blinkR: 0, posX: 0.5, posY: 0.5, depth: 50,
    browInnerUp: 0, browOuterUpL: 0, browOuterUpR: 0, lipCornerDrop: 0,
  };
  private filters = new Map<ParamId, OneEuroFilter>();
  private stageFilters: { panX: OneEuroFilter | null; panY: OneEuroFilter | null; scale: OneEuroFilter | null } = {
    panX: null,
    panY: null,
    scale: null,
  };
  private smoothed: Partial<ParamValues> = {};
  private smoothedStage: TrackedStageTransform = { panX: 0, panY: 0, scale: 1 };
  private latestLandmarks: Array<{ x: number; y: number; z: number }> = [];

  public async start(
    videoEl: HTMLVideoElement,
    unsupportedMessage = 'Camera access is unavailable.',
    onEnded?: () => void
  ): Promise<void> {
    this.stop();
    const session = this.sessionSeq;
    this.video = videoEl;

    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error(unsupportedMessage);
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          facingMode: 'user',
          frameRate: { ideal: 30 },
        },
        audio: false,
      });
      if (session !== this.sessionSeq) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      this.stream = stream;
      for (const track of stream.getVideoTracks()) {
        track.addEventListener('ended', () => {
          if (this.sessionSeq !== session) return;
          this.stop();
          onEnded?.();
        }, { once: true });
      }
      await this.attachVideo(this.video);
      if (session !== this.sessionSeq) return;

      if (!this.landmarker) {
        const { FaceLandmarker, PoseLandmarker, FilesetResolver } = await import('@mediapipe/tasks-vision');
        if (session !== this.sessionSeq) return;
        const fileset = await FilesetResolver.forVisionTasks(WASM_LOCAL);
        if (session !== this.sessionSeq) return;

        const createLandmarker = (delegate: 'GPU' | 'CPU') =>
          FaceLandmarker.createFromOptions(fileset, {
            baseOptions: { modelAssetPath: MODEL_LOCAL, delegate },
            outputFaceBlendshapes: true,
            outputFacialTransformationMatrixes: true,
            runningMode: 'VIDEO',
            numFaces: 1,
          });

        let landmarker: FaceLandmarker;
        try {
          landmarker = await createLandmarker('GPU');
        } catch {
          if (session !== this.sessionSeq) return;
          landmarker = await createLandmarker('CPU');
        }
        if (session !== this.sessionSeq) {
          landmarker.close();
          return;
        }
        this.landmarker = landmarker;

        // Best-effort offline PoseLandmarker (Lite) for coarse upper-body & dual-arm tracking
        if (!this.poseLandmarker) {
          try {
            const createPose = (delegate: 'GPU' | 'CPU') =>
              PoseLandmarker.createFromOptions(fileset, {
                baseOptions: { modelAssetPath: POSE_MODEL_LOCAL, delegate },
                runningMode: 'VIDEO',
                numPoses: 1,
                minPoseDetectionConfidence: 0.45,
                minPosePresenceConfidence: 0.45,
                minTrackingConfidence: 0.45,
              });
            let pose: PoseLandmarker;
            try {
              pose = await createPose('GPU');
            } catch {
              pose = await createPose('CPU');
            }
            if (session !== this.sessionSeq) {
              pose.close();
            } else {
              this.poseLandmarker = pose;
            }
          } catch {
            // Optional pose model missing/unsupported: continue with face-only tracking
            this.poseLandmarker = null;
          }
        }
      }

      this.running = true;
      this.lastStepMs = performance.now();
      this.fpsTimestamp = this.lastStepMs;
      this.frameCounter = 0;
      this.currentFps = 0;
    } catch (err) {
      if (session !== this.sessionSeq) return;
      this.stop();
      throw err;
    }
  }

  public async attachVideo(videoEl: HTMLVideoElement): Promise<void> {
    if (this.video !== videoEl) {
      if (this.video) this.video.srcObject = null;
      this.video = videoEl;
    }

    const stream = this.stream;
    if (!stream || videoEl.srcObject === stream) return;
    this.lastVideoTime = -1;
    videoEl.srcObject = stream;
    try {
      await videoEl.play();
    } catch (err) {
      // Detaching a video during a stop or layout switch can interrupt play().
      if (this.video === videoEl && this.stream === stream) throw err;
    }
  }

  private clearPendingTrackFrame(): void {
    const frame = this.pendingTrackFrame;
    this.pendingTrackFrame = null;
    if (frame) {
      try {
        frame.close();
      } catch {
        // ignore
      }
    }
  }

  private stopBackgroundFramePump(): void {
    const reader = this.trackFrameReader;
    this.trackFrameReader = null;
    if (reader) {
      void reader.cancel().catch(() => {
        // ignore
      });
    }
    this.clearPendingTrackFrame();
    this.bgFrameCanvas = null;
    this.bgFrameCtx = null;
  }

  /**
   * Lazily taps the live camera MediaStreamTrack via MediaStreamTrackProcessor ONLY when
   * running in background AND `<video>` compositing has stalled. Never runs in foreground,
   * keeping normal camera capture 100% zero-copy and stutter-free.
   */
  private ensureBackgroundFramePump(): void {
    if (this.trackFrameReader || !this.stream) return;
    const session = this.sessionSeq;
    const Ctor = (globalThis as { MediaStreamTrackProcessor?: MediaStreamTrackProcessorCtor })
      .MediaStreamTrackProcessor;
    const track = this.stream.getVideoTracks()[0];
    if (typeof Ctor !== 'function' || !track) return;

    try {
      const processor = new Ctor({ track, maxBufferSize: 1 });
      const reader = processor.readable.getReader();
      this.trackFrameReader = reader;

      void (async () => {
        try {
          while (this.sessionSeq === session && this.trackFrameReader === reader) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value) continue;
            if (this.sessionSeq !== session || this.trackFrameReader !== reader) {
              try {
                value.close();
              } catch {
                // ignore
              }
              break;
            }
            const prev = this.pendingTrackFrame;
            this.pendingTrackFrame = value;
            if (prev) {
              try {
                prev.close();
              } catch {
                // ignore
              }
            }
          }
        } catch {
          // Track ended or reader cancelled
        } finally {
          if (this.trackFrameReader === reader) {
            this.trackFrameReader = null;
          }
        }
      })();
    } catch {
      // Fall back gracefully to <video> element only
    }
  }

  private consumeBackgroundFrame(): HTMLCanvasElement | null {
    const frame = this.pendingTrackFrame;
    this.pendingTrackFrame = null;
    if (!frame) return null;
    try {
      const w = Math.max(1, Math.round(frame.displayWidth || frame.codedWidth || 640));
      const h = Math.max(1, Math.round(frame.displayHeight || frame.codedHeight || 480));
      if (!this.bgFrameCanvas && typeof document !== 'undefined') {
        this.bgFrameCanvas = document.createElement('canvas');
        this.bgFrameCtx = this.bgFrameCanvas.getContext('2d', { alpha: false });
      }
      const canvas = this.bgFrameCanvas;
      const ctx = this.bgFrameCtx;
      if (!canvas || !ctx) return null;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(frame as unknown as CanvasImageSource, 0, 0, w, h);
      return canvas;
    } catch {
      return null;
    } finally {
      try {
        frame.close();
      } catch {
        // ignore
      }
    }
  }

  public stop(): void {
    this.sessionSeq++;
    this.running = false;
    this.stopBackgroundFramePump();
    this.latestLandmarks = [];
    this.hasAutoPosCal = false;
    this.filters.clear();
    this.stageFilters = { panX: null, panY: null, scale: null };
    this.smoothedStage = { panX: 0, panY: 0, scale: 1 };
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.video) {
      this.video.srcObject = null;
      this.video = null;
    }
  }

  public calibrateNeutral(): void {
    this.calibration = { ...this.lastRawPose };
    this.hasAutoPosCal = true;
  }

  public getLandmarks(): Array<{ x: number; y: number; z: number }> {
    return this.latestLandmarks;
  }

  public isRunning(): boolean {
    return this.running;
  }

  public step(
    config: FaceTrackingConfig,
    options?: { petEyeCompensation?: boolean; backgroundMode?: boolean }
  ): {
    params: Partial<ParamValues> | null;
    telemetry: TrackingTelemetry;
    stageTransform: TrackedStageTransform | null;
  } {
    const hasVideoReady = this.video !== null && this.video.readyState >= 2;
    const hasBgFrame = this.pendingTrackFrame !== null;
    if (!this.running || !this.landmarker || (!hasVideoReady && !hasBgFrame)) {
      return {
        params: null,
        stageTransform: null,
        telemetry: {
          active: this.running,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
        },
      };
    }

    const now = performance.now();
    const isHidden = typeof document !== 'undefined' && document.hidden;
    const inBackground = Boolean(options?.backgroundMode) || isHidden;
    const videoAdvanced = hasVideoReady && this.video!.currentTime !== this.lastVideoTime;

    let detectSource: HTMLVideoElement | HTMLCanvasElement | null = null;
    if (!inBackground) {
      // Foreground: strictly use <video> zero-copy path and stop any background pump immediately.
      if (videoAdvanced) {
        detectSource = this.video!;
        this.lastVideoTime = this.video!.currentTime;
        this.lastVideoAdvanceMs = now;
        if (this.trackFrameReader || this.pendingTrackFrame) {
          this.stopBackgroundFramePump();
        }
      }
    } else if (videoAdvanced) {
      detectSource = this.video!;
      this.lastVideoTime = this.video!.currentTime;
      this.lastVideoAdvanceMs = now;
      this.clearPendingTrackFrame();
    } else {
      // Background & <video> stalled: lazily spin up MediaStreamTrackProcessor fallback.
      const videoStalled = this.lastVideoAdvanceMs === 0 || now - this.lastVideoAdvanceMs >= 220;
      if (videoStalled) {
        this.ensureBackgroundFramePump();
        if (this.pendingTrackFrame !== null) {
          detectSource = this.consumeBackgroundFrame();
        }
      }
    }

    if (!detectSource) {
      return {
        params: Object.keys(this.smoothed).length ? this.smoothed : null,
        stageTransform: this.latestLandmarks.length > 0 ? this.smoothedStage : null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          faceDetected: this.latestLandmarks.length > 0,
          confidence: this.latestLandmarks.length > 0 ? 0.96 : 0,
          headYaw: this.smoothed.ParamAngleX ?? 0,
          headPitch: this.smoothed.ParamAngleY ?? 0,
          headRoll: this.smoothed.ParamAngleZ ?? 0,
          jawOpen: this.smoothed.ParamMouthOpenY ?? 0,
          eyeBlinkL: 1 - (this.smoothed.ParamEyeLOpen ?? 1),
          eyeBlinkR: 1 - (this.smoothed.ParamEyeROpen ?? 1),
        },
      };
    }

    const dt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
    this.lastStepMs = now;
    this.frameCounter++;
    if (now - this.fpsTimestamp >= 1000) {
      this.currentFps = Math.round((this.frameCounter * 1000) / (now - this.fpsTimestamp));
      this.frameCounter = 0;
      this.fpsTimestamp = now;
    }

    // MediaPipe VIDEO mode requires strictly monotonically increasing timestamps even across rAF/worker handoffs.
    const detectTs = Math.max(Math.round(now), this.lastDetectTs + 1);
    this.lastDetectTs = detectTs;

    let result;
    try {
      result = this.landmarker.detectForVideo(detectSource, detectTs);
    } catch {
      return {
        params: Object.keys(this.smoothed).length ? this.smoothed : null,
        stageTransform: this.latestLandmarks.length > 0 ? this.smoothedStage : null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          faceDetected: this.latestLandmarks.length > 0,
          confidence: this.latestLandmarks.length > 0 ? 0.9 : 0,
          headYaw: this.smoothed.ParamAngleX ?? 0,
          headPitch: this.smoothed.ParamAngleY ?? 0,
          headRoll: this.smoothed.ParamAngleZ ?? 0,
          jawOpen: this.smoothed.ParamMouthOpenY ?? 0,
          eyeBlinkL: 1 - (this.smoothed.ParamEyeLOpen ?? 1),
          eyeBlinkR: 1 - (this.smoothed.ParamEyeROpen ?? 1),
        },
      };
    }
    const hasFace = result.faceLandmarks && result.faceLandmarks.length > 0;

    // Run lightweight PoseLandmarker on every 2nd video frame (~15-30 Hz) for smooth coarse dual-arm tracking
    if (config.poseTracking !== false && this.poseLandmarker) {
      this.poseStepCounter++;
      if (this.poseStepCounter % 2 === 1) {
        try {
          const poseTs = Math.max(detectTs, this.lastPoseDetectTs + 1);
          this.lastPoseDetectTs = poseTs;
          const poseRes = this.poseLandmarker.detectForVideo(detectSource, poseTs);
          const poseLm = poseRes.landmarks?.[0];
          this.lastCoarsePose = extractCoarseArmPose(poseLm, config.mirror);
        } catch {
          // Ignore transient pose frame errors
        }
      }
    } else {
      this.lastCoarsePose = { detected: false, armL: 0, armR: 0, elbowL: 0, elbowR: 0, shoulderRollDeg: 0 };
    }

    if (!hasFace) {
      this.latestLandmarks = [];
      return {
        params: null,
        stageTransform: null,
        telemetry: {
          active: true,
          fps: this.currentFps,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
        },
      };
    }

    this.latestLandmarks = result.faceLandmarks[0];

    const bs: Record<string, number> = {};
    if (result.faceBlendshapes && result.faceBlendshapes[0]) {
      for (const cat of result.faceBlendshapes[0].categories) {
        bs[cat.categoryName] = cat.score;
      }
    }

    let rawYaw = 0;
    let rawPitch = 0;
    let rawRoll = 0;
    const matrixData = result.facialTransformationMatrixes?.[0]?.data;
    if (matrixData) {
      const euler = matrixToEulerDeg(matrixData);
      rawYaw = euler.yaw;
      rawPitch = euler.pitch;
      rawRoll = euler.roll;
    }

    const rawJaw = bs.jawOpen ?? 0;

    const screenRightSign = config.mirror ? 1 : -1;
    const headSens = config.headSensitivity;
    const eyeSens = config.eyeSensitivity;
    const mouthSens = config.mouthSensitivity;

    const { yawDeg, pitchDeg, rollDeg } = mapWebcamHeadAngles(
      { yaw: rawYaw, pitch: rawPitch, roll: rawRoll },
      this.calibration,
      headSens,
      config.mirror
    );

    // Eyes & Gaze (optional pet-mode downward-gaze anti-squint & centering compensation)
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDownL = bs.eyeLookDownLeft ?? 0;
    const lookDownR = bs.eyeLookDownRight ?? 0;
    const lookDown = (lookDownL + lookDownR) * 0.5;

    const eyeGaze = computeEyeAndGazeParams({
      blinkL,
      blinkR,
      wideL,
      wideR,
      lookOutL,
      lookInL,
      lookOutR,
      lookInR,
      lookUp,
      lookDown,
      lookDownL,
      lookDownR,
      eyeSensitivity: eyeSens,
      mirror: config.mirror,
      petMode: Boolean(options?.petEyeCompensation),
      calibrationGazeX: this.calibration.gazeX,
      calibrationGazeY: this.calibration.gazeY,
      calibrationBlinkL: this.calibration.blinkL,
      calibrationBlinkR: this.calibration.blinkR,
    });

    const faceCenter = extractWebcamFaceCenter(this.latestLandmarks);
    const rawPosX = faceCenter.x;
    const rawPosY = faceCenter.y;
    const rawDepth = extractWebcamFaceDepth(matrixData, this.latestLandmarks);
    const rawBrowInner = bs.browInnerUp ?? 0;
    const rawBrowOuterL = bs.browOuterUpLeft ?? 0;
    const rawBrowOuterR = bs.browOuterUpRight ?? 0;
    // Direct geometric lip-corner vertical drop relative to mouth center (normalized by mouth width):
    // +Y is downward in image coords, so larger cornerDrop = mouth corners pulled down (撇嘴/frown)!
    let rawLipCornerDrop = 0;
    const lm61 = this.latestLandmarks[61];
    const lm291 = this.latestLandmarks[291];
    const lm13 = this.latestLandmarks[13];
    const lm14 = this.latestLandmarks[14];
    if (lm61 && lm291 && lm13 && lm14) {
      const mw = Math.max(0.02, Math.hypot(lm291.x - lm61.x, lm291.y - lm61.y));
      const cornerY = (lm61.y + lm291.y) * 0.5;
      const centerY = (lm13.y + lm14.y) * 0.5;
      rawLipCornerDrop = (cornerY - centerY) / mw;
    }
    if (!this.hasAutoPosCal) {
      this.calibration.posX = rawPosX;
      this.calibration.posY = rawPosY;
      this.calibration.depth = rawDepth;
      this.calibration.browInnerUp = Math.min(0.38, rawBrowInner);
      this.calibration.browOuterUpL = Math.min(0.38, rawBrowOuterL);
      this.calibration.browOuterUpR = Math.min(0.38, rawBrowOuterR);
      this.calibration.lipCornerDrop = rawLipCornerDrop;
      this.hasAutoPosCal = true;
    }
    const calPosX = this.calibration.posX ?? rawPosX;
    const calPosY = this.calibration.posY ?? rawPosY;
    const calDepth = this.calibration.depth ?? rawDepth;
    // Mirror webcam X so leaning right moves character right (+X); moving up in frame moves +Y
    const posDeltaX = (rawPosX - calPosX) * (config.mirror ? -1 : 1);
    const posDeltaY = calPosY - rawPosY;

    this.lastRawPose = {
      yaw: rawYaw,
      pitch: rawPitch,
      roll: rawRoll,
      mouthOpen: rawJaw,
      gazeX: eyeGaze.rawGazeX,
      gazeY: eyeGaze.rawGazeY,
      blinkL,
      blinkR,
      posX: rawPosX,
      posY: rawPosY,
      depth: rawDepth,
      browInnerUp: Math.min(0.38, rawBrowInner),
      browOuterUpL: Math.min(0.38, rawBrowOuterL),
      browOuterUpR: Math.min(0.38, rawBrowOuterR),
      lipCornerDrop: rawLipCornerDrop,
    };

    const rawStage = mapWebcamStageTransform({
      rawPosX,
      rawPosY,
      rawDepth,
      calPosX,
      calPosY,
      calDepth,
      mirror: config.mirror,
      positionTracking: config.positionTracking,
      positionSensitivity: config.positionSensitivity,
      zoomSensitivity: config.zoomSensitivity,
    });

    const mappedEyeLOpen = eyeGaze.eyeLOpen;
    const mappedEyeROpen = eyeGaze.eyeROpen;
    const gazeX = eyeGaze.gazeX;
    const gazeY = eyeGaze.gazeY;

    const smileScoreL = clamp((bs.mouthSmileLeft ?? 0) * 0.72 + squintL * 0.65, 0, 1);
    const smileScoreR = clamp((bs.mouthSmileRight ?? 0) * 0.72 + squintR * 0.65, 0, 1);

    // Eyebrows (Y + Angle + Form): subtract calibrated resting baseline + small deadzone so relaxed
    // brows stay naturally at 0 while deliberate raises, sad inner-up, and angry furrowing stay lively!
    const browUpInner = Math.max(0, rawBrowInner - (this.calibration.browInnerUp ?? 0.12) - 0.05);
    const browUpL = Math.max(0, rawBrowOuterL - (this.calibration.browOuterUpL ?? 0.12) - 0.05);
    const browUpR = Math.max(0, rawBrowOuterR - (this.calibration.browOuterUpR ?? 0.12) - 0.05);
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;
    const rawBrowLY = clamp(browUpL * 0.85 + browUpInner * 0.55 - browDownL * 1.95, -1, 1);
    const rawBrowRY = clamp(browUpR * 0.85 + browUpInner * 0.55 - browDownR * 1.95, -1, 1);
    const rawBrowLAngle = clamp(browUpInner * 1.35 - browDownL * 2.15, -1, 1);
    const rawBrowRAngle = clamp(browUpInner * 1.35 - browDownR * 2.15, -1, 1);
    const rawBrowLForm = clamp(browUpL * 0.95 + browUpInner * 0.65 - browDownL * 1.85, -1, 1);
    const rawBrowRForm = clamp(browUpR * 0.95 + browUpInner * 0.65 - browDownR * 1.85, -1, 1);

    // VBridger Extended Mouth & Cheek ARKit Channels + Geometric Lip-Corner Frown Fusion
    const mouthOpenY = clamp((rawJaw - this.calibration.mouthOpen * 0.5) * 1.78 * mouthSens, 0, 1);
    const rawSmileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    const smileAvg = Math.max(0, rawSmileAvg - 0.06);
    const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
    const pressAvg = ((bs.mouthPressLeft ?? 0) + (bs.mouthPressRight ?? 0)) * 0.5;
    const notSmiling = 1 - clamp(smileAvg * 3.5, 0, 1);
    const lowerShrug = (bs.mouthShrugLower ?? 0) * notSmiling;
    const geoCornerDelta = rawLipCornerDrop - (this.calibration.lipCornerDrop ?? rawLipCornerDrop);
    // Geometric downward corner drop fires reliably even when MediaPipe mouthFrown stays small!
    const geoFrown = Math.max(0, geoCornerDelta - 0.012) * 11.5 * notSmiling;
    const pucker = clamp((bs.mouthPucker ?? 0) * 1.45 * mouthSens, 0, 1);
    const funnel = clamp((bs.mouthFunnel ?? 0) * 1.55 * mouthSens, 0, 1);
    // ARKit mouthRight moves toward user's anatomical right (screen right); ParamMouthX > 0 shifts screen right.
    const mouthSide = ((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) * 1.5 * screenRightSign;
    const mouthForm = clamp(
      smileAvg * 1.55 -
        (frownAvg * 3.4 + geoFrown + lowerShrug * 0.95 + pressAvg * 0.55 * notSmiling) * mouthSens -
        pucker * 0.45,
      -1,
      1
    );
    const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.5, 0, 1);
    const cheek = clamp(0.2 + smileAvg * 0.72 + cheekPuff * 0.35 + (bs.cheekSquintLeft ?? 0) * 0.25, 0, 1);

    const pose = this.lastCoarsePose;
    const target: Partial<ParamValues> = {
      ParamAngleX: yawDeg,
      ParamAngleY: pitchDeg,
      ParamAngleZ: rollDeg,
      ParamBodyAngleX: clamp(yawDeg * 0.42 + posDeltaX * 48 * headSens, -15, 15),
      ParamBodyAngleY: clamp(pitchDeg * 0.28 + posDeltaY * 42 * headSens, -10, 10),
      ParamBodyAngleZ: clamp(
        rollDeg * 0.42 + posDeltaX * 22 * headSens + (pose.detected ? pose.shoulderRollDeg * 0.25 : 0),
        -12,
        12
      ),
      ParamArmL: pose.detected
        ? pose.armL
        : clamp(-posDeltaX * 0.16 + posDeltaY * 0.12, -0.18, 0.22),
      ParamArmR: pose.detected
        ? pose.armR
        : clamp(posDeltaX * 0.16 + posDeltaY * 0.12, -0.18, 0.22),
      ParamElbowL: pose.detected ? pose.elbowL : 0,
      ParamElbowR: pose.detected ? pose.elbowR : 0,
      ParamEyeLOpen: mappedEyeLOpen,
      ParamEyeROpen: mappedEyeROpen,
      ParamEyeLSmile: config.mirror ? smileScoreR : smileScoreL,
      ParamEyeRSmile: config.mirror ? smileScoreL : smileScoreR,
      ParamEyeBallX: gazeX,
      ParamEyeBallY: gazeY,
      ParamBrowLY: config.mirror ? rawBrowRY : rawBrowLY,
      ParamBrowRY: config.mirror ? rawBrowLY : rawBrowRY,
      ParamBrowLAngle: config.mirror ? rawBrowRAngle : rawBrowLAngle,
      ParamBrowRAngle: config.mirror ? rawBrowLAngle : rawBrowRAngle,
      ParamBrowLForm: config.mirror ? rawBrowRForm : rawBrowLForm,
      ParamBrowRForm: config.mirror ? rawBrowLForm : rawBrowRForm,
      ParamMouthOpenY: mouthOpenY,
      ParamMouthForm: mouthForm,
      ParamMouthFunnel: funnel,
      ParamMouthPucker: pucker,
      ParamMouthX: clamp(mouthSide, -1, 1),
      ParamCheekPuff: cheekPuff,
      ParamCheek: cheek,
    };

    // Per-channel One-Euro Adaptive Low-Pass Filtering
    // Higher config.smoothing -> lower minCutoff (silky steady), lower smoothing -> higher minCutoff (snappy)
    const baseMinCutoff = 0.65 + (1 - config.smoothing) * 3.8;
    const baseBeta = 0.02 + (1 - config.smoothing) * 0.14;

    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      let f = this.filters.get(key);
      const isSnappy = key.includes('Eye') || key.includes('Mouth');
      const minC = isSnappy ? baseMinCutoff * 1.65 : baseMinCutoff;
      const beta = isSnappy ? baseBeta * 1.8 : baseBeta;
      if (!f) {
        f = new OneEuroFilter(minC, beta);
        this.filters.set(key, f);
      } else {
        f.setParams(minC, beta);
      }
      this.smoothed[key] = f.filter(val, dt);
    }

    const stageMinC = baseMinCutoff * 0.78;
    const stageBeta = baseBeta * 0.85;
    if (!this.stageFilters.panX) {
      this.stageFilters.panX = new OneEuroFilter(stageMinC, stageBeta);
      this.stageFilters.panY = new OneEuroFilter(stageMinC, stageBeta);
      this.stageFilters.scale = new OneEuroFilter(stageMinC, stageBeta);
    } else {
      this.stageFilters.panX.setParams(stageMinC, stageBeta);
      this.stageFilters.panY!.setParams(stageMinC, stageBeta);
      this.stageFilters.scale!.setParams(stageMinC, stageBeta);
    }
    this.smoothedStage = {
      panX: this.stageFilters.panX.filter(rawStage.panX, dt),
      panY: this.stageFilters.panY!.filter(rawStage.panY, dt),
      scale: this.stageFilters.scale!.filter(rawStage.scale, dt),
    };

    return {
      params: this.smoothed,
      stageTransform: this.smoothedStage,
      telemetry: {
        active: true,
        fps: this.currentFps,
        faceDetected: true,
        confidence: 0.97,
        headYaw: yawDeg,
        headPitch: pitchDeg,
        headRoll: rollDeg,
        jawOpen: mouthOpenY,
        eyeBlinkL: blinkL,
        eyeBlinkR: blinkR,
      },
    };
  }
}

export interface AudioLipSyncSample {
  /** Smooth, C1-continuous jaw opening [0..0.92] */
  open: number;
  /** Subtle mouth rounding for warm / low-formant vowels [0..0.24] */
  funnel: number;
  /** Subtle mouth-corner spread / round offset relative to active expression [-0.10..0.12] */
  formOffset: number;
}

export interface AudioLipSyncOptions {
  /** Mouth sensitivity multiplier (default 1.0) */
  sensitivity?: number;
  /** Extra smoothing factor in [0.05..0.85] (default 0.35) */
  smoothing?: number;
  /** Optional normalized spectral warmth in [0..1] (0 = bright I/E, 0.5 = neutral A, 1 = warm O/U) */
  spectralWarmth?: number;
}

/**
 * Pure frame-rate-independent volume-driven lip-sync envelope & critically-damped spring filter.
 *
 * Designed for soft, natural, chatter-free VTuber mouth motion:
 * - Adaptive noise floor with hysteresis gate (stays cleanly closed in silence)
 * - Adaptive speech peak tracking + soft-knee tanh compression (plush dynamics, no harsh clipping)
 * - Short syllable micro-dip hold (bridges brief consonant gaps inside words)
 * - Asymmetric attack/release envelope + analytical critically-damped 2nd-order spring
 *   (C1-continuous S-curve acceleration/deceleration with zero overshoot)
 */
export class AudioLipSyncEnvelope {
  private noiseFloor = 0.014;
  private peakLevel = 0.135;
  private speaking = false;
  private holdTimer = 0;
  private env = 0;
  private pos = 0;
  private vel = 0;
  private smoothWarmth = 0.45;

  public reset(): void {
    this.noiseFloor = 0.014;
    this.peakLevel = 0.135;
    this.speaking = false;
    this.holdTimer = 0;
    this.env = 0;
    this.pos = 0;
    this.vel = 0;
    this.smoothWarmth = 0.45;
  }

  public step(
    rms: number,
    dtSec: number,
    options?: AudioLipSyncOptions
  ): AudioLipSyncSample {
    const dt = clamp(Number.isFinite(dtSec) ? dtSec : 1 / 60, 0.001, 0.05);
    const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;
    const sensitivity = options?.sensitivity ?? 1.0;
    const smoothing = clamp(options?.smoothing ?? 0.35, 0.05, 0.85);
    const sensGain = clamp(0.85 + (sensitivity - 1.0) * 0.42, 0.55, 1.45);

    // 1. Adaptive ambient noise floor
    if (safeRms < this.noiseFloor) {
      const aDown = 1 - Math.exp(-dt / 0.35);
      this.noiseFloor += (safeRms - this.noiseFloor) * aDown;
    } else if (!this.speaking && safeRms < this.noiseFloor * 1.9 + 0.014) {
      const aUp = 1 - Math.exp(-dt / 2.6);
      this.noiseFloor += (safeRms - this.noiseFloor) * aUp;
    }
    this.noiseFloor = clamp(this.noiseFloor, 0.006, 0.042);

    // 2. Hysteresis voice gate + soft-knee excess
    const gateOpen = this.noiseFloor * 1.45 + 0.0085;
    const gateClose = this.noiseFloor * 1.15 + 0.004;
    if (!this.speaking && safeRms >= gateOpen) {
      this.speaking = true;
    } else if (this.speaking && safeRms <= gateClose) {
      this.speaking = false;
    }

    const floorRef = this.speaking ? gateClose : gateOpen;
    const excess = Math.max(0, safeRms - floorRef);

    // 3. Adaptive speech peak tracker (handles both quiet and loud voices gracefully)
    if (this.speaking && safeRms > this.peakLevel) {
      const aPeakUp = 1 - Math.exp(-dt / 0.09);
      this.peakLevel += (safeRms - this.peakLevel) * aPeakUp;
    } else {
      const aPeakDecay = 1 - Math.exp(-dt / 3.4);
      this.peakLevel += (0.135 - this.peakLevel) * aPeakDecay;
    }
    this.peakLevel = clamp(this.peakLevel, 0.095, 0.36);

    // 4. Soft-knee tanh compression (plush mid-range, silky cushion near max opening)
    let rawTarget = 0;
    if (this.speaking && excess > 0) {
      const span = Math.max(0.055, this.peakLevel - floorRef);
      const norm = clamp((excess * sensGain) / span, 0, 2.2);
      const compressed = Math.tanh(Math.pow(norm, 0.88) * 1.26);
      rawTarget = clamp(compressed * 0.9, 0, 0.9);
      // Gently lift whispered speech past the renderer's [0.11..0.145] closed/open crossfade
      // so quiet syllables open softly without fluttering on the closed-mouth boundary.
      if (rawTarget > 0.02 && rawTarget < 0.24) {
        const liftBlend = smoothstep(0.02, 0.14, rawTarget);
        rawTarget = rawTarget + (0.165 + (rawTarget - 0.02) * 0.34 - rawTarget) * liftBlend;
      }
    }

    // 5. Stage 1: Asymmetric envelope follower with short syllable micro-dip hold
    const softFactor = clamp(0.84 + smoothing * 0.52, 0.82, 1.32);
    const tauAttack = 0.028 * softFactor;
    const tauRelease = 0.105 * softFactor;

    if (rawTarget >= this.env) {
      this.holdTimer = 0.028;
      const a = 1 - Math.exp(-dt / tauAttack);
      this.env += (rawTarget - this.env) * a;
    } else if (this.holdTimer > 0) {
      this.holdTimer = Math.max(0, this.holdTimer - dt);
      // Very gentle glide during micro-dip hold to bridge intra-word consonant pauses
      const aHold = 1 - Math.exp(-dt / (0.28 * softFactor));
      this.env += (rawTarget - this.env) * aHold;
    } else {
      const a = 1 - Math.exp(-dt / tauRelease);
      this.env += (rawTarget - this.env) * a;
    }
    if (this.env < 0.001 && rawTarget === 0) {
      this.env = 0;
    }

    // 6. Stage 2: Exact analytical critically-damped 2nd-order spring (C1 S-curve, zero overshoot)
    const omega = (this.env >= this.pos ? 30.0 : 19.5) / softFactor;
    const exp = Math.exp(-omega * dt);
    const diff = this.pos - this.env;
    const c = this.vel + omega * diff;
    const nextPos = this.env + (diff + c * dt) * exp;
    const nextVel = (this.vel - c * omega * dt) * exp;

    if (nextPos <= 0.0015 && this.env <= 0.0015 && Math.abs(nextVel) < 0.015) {
      this.pos = 0;
      this.vel = 0;
    } else {
      this.pos = clamp(nextPos, 0, 0.92);
      this.vel = nextVel;
    }

    // 7. Gentle spectral vowel co-articulation (heavily damped, zero at rest)
    const targetWarmth =
      options?.spectralWarmth !== undefined && Number.isFinite(options.spectralWarmth)
        ? clamp(options.spectralWarmth, 0, 1)
        : 0.45;
    const aWarm = 1 - Math.exp(-dt / (0.14 * softFactor));
    this.smoothWarmth += (targetWarmth - this.smoothWarmth) * aWarm;

    const openWeight = smoothstep(0.1, 0.42, this.pos);
    const funnel =
      openWeight > 0 ? clamp(smoothstep(0.42, 0.88, this.smoothWarmth) * 0.24 * openWeight, 0, 0.24) : 0;
    const formOffset =
      openWeight > 0 ? clamp((0.46 - this.smoothWarmth) * 0.24 * openWeight, -0.1, 0.12) : 0;

    return {
      open: this.pos,
      funnel,
      formOffset,
    };
  }
}

export class AudioLipSyncAnalyzer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private stream: MediaStream | null = null;
  private timeData: Float32Array<ArrayBuffer> | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;
  private envelope = new AudioLipSyncEnvelope();
  private lastSampleMs = 0;
  private sessionSeq = 0;

  public async start(onEnded?: () => void): Promise<void> {
    this.stop();
    const seq = ++this.sessionSeq;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
    if (seq !== this.sessionSeq) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    this.stream = stream;
    try {
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', () => {
          if (seq !== this.sessionSeq) return;
          this.stop();
          onEnded?.();
        }, { once: true });
      }
      this.ctx = new AudioContext();
      if (this.ctx.state === 'suspended') {
        void this.ctx.resume().catch(() => {
          // ignore
        });
      }
      const src = this.ctx.createMediaStreamSource(this.stream);
      // Voice-band conditioning: remove desk thumps / fan hum (<140 Hz) and harsh hiss (>3.4 kHz)
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 140;
      hp.Q.value = 0.7;

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 3400;
      lp.Q.value = 0.7;

      this.analyser = this.ctx.createAnalyser();
      // 1024 samples (~21.3ms at 48kHz) spans multiple pitch periods, eliminating half-cycle RMS jitter
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.84;

      src.connect(hp);
      hp.connect(lp);
      lp.connect(this.analyser);

      this.timeData = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
      this.freqData = new Uint8Array(new ArrayBuffer(this.analyser.frequencyBinCount));
      this.envelope.reset();
      this.lastSampleMs = performance.now();
    } catch (err) {
      this.stop();
      throw err;
    }
  }

  public isRunning(): boolean {
    return this.stream !== null && this.analyser !== null;
  }

  public stop(): void {
    this.sessionSeq++;
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.analyser = null;
    this.timeData = null;
    this.freqData = null;
    this.envelope.reset();
    this.lastSampleMs = 0;
  }

  private computeSpectralWarmth(): number {
    if (!this.analyser || !this.freqData || !this.ctx) return 0.45;
    this.analyser.getByteFrequencyData(this.freqData);
    const binCount = this.freqData.length;
    const nyquist = this.ctx.sampleRate * 0.5;
    if (binCount === 0 || nyquist <= 0) return 0.45;
    const hzPerBin = nyquist / binCount;

    const bandAvg = (loHz: number, hiHz: number) => {
      const b0 = clamp(Math.floor(loHz / hzPerBin), 1, binCount - 1);
      const b1 = clamp(Math.ceil(hiHz / hzPerBin), b0, binCount - 1);
      let sum = 0;
      for (let i = b0; i <= b1; i++) {
        sum += this.freqData![i];
      }
      return sum / Math.max(1, b1 - b0 + 1);
    };

    const low = bandAvg(180, 680);
    const bright = bandAvg(1100, 3000);
    const total = low + bright;
    if (total < 14) return 0.45;
    return clamp(low / total, 0, 1);
  }

  public sample(dtSec?: number, options?: Omit<AudioLipSyncOptions, 'spectralWarmth'>): AudioLipSyncSample {
    if (!this.analyser || !this.timeData) {
      return { open: 0, funnel: 0, formOffset: 0 };
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // ignore
      });
    }

    const now = performance.now();
    const dt =
      dtSec !== undefined && Number.isFinite(dtSec)
        ? dtSec
        : this.lastSampleMs > 0
          ? (now - this.lastSampleMs) / 1000
          : 1 / 60;
    this.lastSampleMs = now;

    this.analyser.getFloatTimeDomainData(this.timeData);
    let sum = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const s = this.timeData[i];
      sum += s * s;
    }
    const rms = Math.sqrt(sum / this.timeData.length);
    const spectralWarmth = this.computeSpectralWarmth();

    return this.envelope.step(rms, dt, {
      sensitivity: options?.sensitivity,
      smoothing: options?.smoothing,
      spectralWarmth,
    });
  }

  public getMouthOpen(dtSec?: number, options?: Omit<AudioLipSyncOptions, 'spectralWarmth'>): number {
    return this.sample(dtSec, options).open;
  }
}
