import type {
  FaceTrackingConfig,
  IPhoneBridgeStatus,
  ParamId,
  ParamValues,
  SharedStudioControl,
  TrackedStageTransform,
  TrackingTelemetry,
} from '../types/live2d.ts';
import { OneEuroFilter } from './bezierWarp.ts';

export interface IPhoneRawPacket {
  timestamp: number;
  hotkey: number;
  faceFound: boolean;
  rotation: { x: number; y: number; z: number };
  position: { x: number; y: number; z: number };
  eyeLeft: { x: number; y: number; z: number };
  eyeRight: { x: number; y: number; z: number };
  blendShapes: Record<string, number>;
  pps?: number;
}

interface CalibrationOffsets {
  yaw: number;
  pitch: number;
  roll: number;
  posX: number;
  posY: number;
  posZ: number;
  jawOpen: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface IphoneStageTransformInput {
  rawPosX: number;
  rawPosY: number;
  rawPosZ: number;
  calPosX: number;
  calPosY: number;
  calPosZ: number;
  mirror: boolean;
  positionTracking: boolean;
  positionSensitivity: number;
  zoomSensitivity: number;
}

/**
 * Maps calibrated VTube Studio iOS UDP head position (x/y/z) to relative stage
 * clip-space translation and depth scale multiplier.
 */
export function mapIphoneStageTransform(input: IphoneStageTransformInput): TrackedStageTransform {
  if (!input.positionTracking) {
    return { panX: 0, panY: 0, scale: 1 };
  }
  const mirrorSign = input.mirror ? -1 : 1;
  const posSens = clamp(input.positionSensitivity, 0, 2);
  const zoomSens = clamp(input.zoomSensitivity, 0, 2);

  const deltaX = (input.rawPosX - input.calPosX) * mirrorSign;
  const deltaY = input.rawPosY - input.calPosY;
  const panX = clamp(deltaX * 0.045 * posSens, -0.75, 0.75);
  const panY = clamp(deltaY * 0.045 * posSens, -0.55, 0.55);

  let scale = 1;
  if (zoomSens > 1e-4) {
    const absCalZ = Math.abs(input.calPosZ);
    const absRawZ = Math.abs(input.rawPosZ);
    if (absCalZ > 2 && absRawZ > 1) {
      const rawRatio = clamp(absCalZ / absRawZ, 0.45, 2.2);
      scale = clamp(Math.pow(rawRatio, zoomSens), 0.55, 1.85);
    } else {
      scale = clamp(Math.exp((input.rawPosZ - input.calPosZ) * 0.055 * zoomSens), 0.55, 1.85);
    }
  }

  return { panX, panY, scale };
}

export interface IPhoneStreamCallbacks {
  onStatus?: (status: IPhoneBridgeStatus) => void;
  onControl?: (control: SharedStudioControl) => void;
  onHotkey?: (hotkey: number) => void;
}

/**
 * Direct Apple ARKit 52 face tracker consuming 60-FPS UDP packets from the
 * VTube Studio iOS app via the local Vite UDP-to-SSE bridge.
 */
export class IPhoneVtsTracker {
  private es: EventSource | null = null;
  private latestPacket: IPhoneRawPacket | null = null;
  private lastPacketMs = 0;
  private lastStepMs = performance.now();
  private lastHotkey = -1;
  private lastHotkeyMs = 0;
  private bridgeAvailable = false;

  private calibration: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, posX: 0, posY: 0, posZ: 0, jawOpen: 0 };
  private hasAutoPosCal = false;
  private lastRawPose: CalibrationOffsets = { yaw: 0, pitch: 0, roll: 0, posX: 0, posY: 0, posZ: 0, jawOpen: 0 };
  private filters = new Map<ParamId, OneEuroFilter>();
  private stageFilters: { panX: OneEuroFilter | null; panY: OneEuroFilter | null; scale: OneEuroFilter | null } = {
    panX: null,
    panY: null,
    scale: null,
  };
  private smoothed: Partial<ParamValues> = {};
  private smoothedStage: TrackedStageTransform = { panX: 0, panY: 0, scale: 1 };
  private status: IPhoneBridgeStatus = {
    connected: false,
    receiving: false,
    iphoneIp: '',
    iphonePort: 21412,
    listenPort: 11125,
    pps: 0,
    pcIps: [],
    lastError: null,
  };

  /**
   * Probes whether the local Vite UDP bridge middleware is active.
   * Returns null silently on static-only hosts (e.g. Cloudflare Workers).
   */
  public async probeBridge(): Promise<IPhoneBridgeStatus | null> {
    if (typeof window === 'undefined' || typeof fetch === 'undefined') return null;
    try {
      const res = await fetch('/api/iphone/status', { cache: 'no-store' });
      const contentType = res.headers.get('content-type') || '';
      if (!res.ok || !contentType.includes('application/json')) {
        this.bridgeAvailable = false;
        return null;
      }
      const data = (await res.json()) as IPhoneBridgeStatus;
      if (typeof data.connected !== 'boolean') {
        this.bridgeAvailable = false;
        return null;
      }
      this.bridgeAvailable = true;
      this.status = data;
      return data;
    } catch {
      this.bridgeAvailable = false;
      return null;
    }
  }

  public isBridgeAvailable(): boolean {
    return this.bridgeAvailable;
  }

  public subscribe(callbacks: IPhoneStreamCallbacks): void {
    this.unsubscribe();
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;

    const es = new EventSource('/api/iphone/stream');
    this.es = es;

    es.addEventListener('status', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as IPhoneBridgeStatus;
        this.bridgeAvailable = true;
        this.status = parsed;
        if (!parsed.connected) {
          this.latestPacket = null;
          this.hasAutoPosCal = false;
          this.filters.clear();
          this.stageFilters = { panX: null, panY: null, scale: null };
          this.smoothedStage = { panX: 0, panY: 0, scale: 1 };
        }
        callbacks.onStatus?.(parsed);
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('control', (ev) => {
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as SharedStudioControl;
        callbacks.onControl?.(parsed);
      } catch {
        // ignore parse errors
      }
    });

    es.addEventListener('tracking', (ev) => {
      try {
        const pkt = JSON.parse((ev as MessageEvent).data) as IPhoneRawPacket;
        this.latestPacket = pkt;
        this.lastPacketMs = performance.now();
        if (!this.status.connected) {
          this.status = { ...this.status, connected: true, receiving: true };
        }
        if (pkt.hotkey >= 1 && pkt.hotkey <= 8) {
          const now = performance.now();
          if (pkt.hotkey !== this.lastHotkey || now - this.lastHotkeyMs > 450) {
            this.lastHotkey = pkt.hotkey;
            this.lastHotkeyMs = now;
            callbacks.onHotkey?.(pkt.hotkey);
          }
        } else if (pkt.hotkey === -1) {
          this.lastHotkey = -1;
        }
      } catch {
        // ignore parse errors
      }
    });
  }

  public unsubscribe(): void {
    if (this.es) {
      this.es.close();
      this.es = null;
    }
    this.latestPacket = null;
    this.hasAutoPosCal = false;
    this.filters.clear();
    this.stageFilters = { panX: null, panY: null, scale: null };
    this.smoothedStage = { panX: 0, panY: 0, scale: 1 };
  }

  public async connectPhone(ip: string, port = 21412): Promise<IPhoneBridgeStatus> {
    const res = await fetch('/api/iphone/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ip: ip.trim(), port }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error('BRIDGE_UNAVAILABLE');
    }
    const data = (await res.json()) as { ok: boolean; status?: IPhoneBridgeStatus; error?: string };
    if (!res.ok || !data.ok || !data.status) {
      throw new Error(data.error || 'CONNECT_FAILED');
    }
    this.bridgeAvailable = true;
    this.status = data.status;
    return data.status;
  }

  public async disconnectPhone(): Promise<IPhoneBridgeStatus> {
    const res = await fetch('/api/iphone/disconnect', { method: 'POST' });
    this.latestPacket = null;
    this.hasAutoPosCal = false;
    this.filters.clear();
    this.stageFilters = { panX: null, panY: null, scale: null };
    this.smoothedStage = { panX: 0, panY: 0, scale: 1 };
    const contentType = res.headers.get('content-type') || '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as { ok: boolean; status?: IPhoneBridgeStatus };
      if (data.status) {
        this.status = data.status;
      }
    }
    return this.status;
  }

  public async pushControl(patch: Partial<SharedStudioControl>): Promise<void> {
    if (!this.bridgeAvailable) return;
    try {
      await fetch('/api/iphone/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
    } catch {
      // ignore if local bridge server is stopped
    }
  }

  public calibrateNeutral(): void {
    this.calibration = { ...this.lastRawPose };
    this.hasAutoPosCal = true;
  }

  public isReceiving(): boolean {
    return (
      this.status.connected &&
      this.latestPacket !== null &&
      performance.now() - this.lastPacketMs < 1500
    );
  }

  public getStatus(): IPhoneBridgeStatus {
    return this.status;
  }

  public step(
    config: FaceTrackingConfig
  ): {
    params: Partial<ParamValues> | null;
    telemetry: TrackingTelemetry;
    stageTransform: TrackedStageTransform | null;
  } {
    const now = performance.now();
    const fresh = this.latestPacket !== null && now - this.lastPacketMs < 1500;
    const active = this.status.connected || fresh;

    if (!fresh || !this.latestPacket || !this.latestPacket.faceFound) {
      return {
        params: null,
        stageTransform: null,
        telemetry: {
          active,
          fps: fresh ? this.status.pps || this.latestPacket?.pps || 60 : 0,
          faceDetected: false,
          confidence: 0,
          headYaw: 0,
          headPitch: 0,
          headRoll: 0,
          jawOpen: 0,
          eyeBlinkL: 0,
          eyeBlinkR: 0,
          error: this.status.lastError ?? undefined,
        },
      };
    }

    const dt = Math.min(Math.max((now - this.lastStepMs) / 1000, 0.004), 0.1);
    this.lastStepMs = now;

    const pkt = this.latestPacket;
    const bs = pkt.blendShapes;

    // Official VTube Studio iOS UDP convention:
    // Rotation.x = Yaw (left/right deg), Rotation.y = Pitch (up/down deg), Rotation.z = Roll (tilt deg)
    const rawYaw = pkt.rotation.x;
    const rawPitch = pkt.rotation.y;
    const rawRoll = pkt.rotation.z;
    const rawPosX = pkt.position.x;
    const rawPosY = pkt.position.y;
    const rawPosZ = pkt.position.z;
    const rawJaw = bs.jawOpen ?? 0;

    if (!this.hasAutoPosCal) {
      this.calibration.posX = rawPosX;
      this.calibration.posY = rawPosY;
      this.calibration.posZ = rawPosZ;
      this.hasAutoPosCal = true;
    }

    this.lastRawPose = {
      yaw: rawYaw,
      pitch: rawPitch,
      roll: rawRoll,
      posX: rawPosX,
      posY: rawPosY,
      posZ: rawPosZ,
      jawOpen: rawJaw,
    };

    const rawStage = mapIphoneStageTransform({
      rawPosX,
      rawPosY,
      rawPosZ,
      calPosX: this.calibration.posX,
      calPosY: this.calibration.posY,
      calPosZ: this.calibration.posZ,
      mirror: config.mirror,
      positionTracking: config.positionTracking,
      positionSensitivity: config.positionSensitivity,
      zoomSensitivity: config.zoomSensitivity,
    });

    const mirrorSign = config.mirror ? -1 : 1;
    // ARKit anatomical-right channels (gaze right, mouth right) are already positive toward screen right.
    const screenRightSign = config.mirror ? 1 : -1;
    const headSens = config.headSensitivity;
    const eyeSens = config.eyeSensitivity;
    const mouthSens = config.mouthSensitivity;

    const yawDeg = clamp((rawYaw - this.calibration.yaw) * 1.05 * headSens * mirrorSign, -30, 30);
    const pitchDeg = clamp((rawPitch - this.calibration.pitch) * 1.05 * headSens, -30, 30);
    const rollDeg = clamp((rawRoll - this.calibration.roll) * 1.0 * headSens * mirrorSign, -30, 30);
    const posLeanX = clamp((rawPosX - this.calibration.posX) * 0.9 * mirrorSign, -8, 8);

    // Eyes (Apple TrueDepth ARKit 52)
    const blinkL = bs.eyeBlinkLeft ?? 0;
    const blinkR = bs.eyeBlinkRight ?? 0;
    const wideL = bs.eyeWideLeft ?? 0;
    const wideR = bs.eyeWideRight ?? 0;
    const squintL = bs.eyeSquintLeft ?? 0;
    const squintR = bs.eyeSquintRight ?? 0;

    const rawEyeOpenL = clamp(1 - blinkL * 1.28 * eyeSens + wideL * 0.24, 0, 1.15);
    const rawEyeOpenR = clamp(1 - blinkR * 1.28 * eyeSens + wideR * 0.24, 0, 1.15);
    const mappedEyeLOpen = config.mirror ? rawEyeOpenR : rawEyeOpenL;
    const mappedEyeROpen = config.mirror ? rawEyeOpenL : rawEyeOpenR;

    const smileScoreL = clamp(((bs.mouthSmileLeft ?? 0) * 0.45 + squintL * 0.4) * 0.85, 0, 0.65);
    const smileScoreR = clamp(((bs.mouthSmileRight ?? 0) * 0.45 + squintR * 0.4) * 0.85, 0, 0.65);

    // Gaze
    const lookOutL = bs.eyeLookOutLeft ?? 0;
    const lookInL = bs.eyeLookInLeft ?? 0;
    const lookOutR = bs.eyeLookOutRight ?? 0;
    const lookInR = bs.eyeLookInRight ?? 0;
    const gazeX = clamp(((lookOutR - lookInR) + (lookInL - lookOutL)) * 0.9 * eyeSens * screenRightSign, -1, 1);
    const lookUp = ((bs.eyeLookUpLeft ?? 0) + (bs.eyeLookUpRight ?? 0)) * 0.5;
    const lookDown = ((bs.eyeLookDownLeft ?? 0) + (bs.eyeLookDownRight ?? 0)) * 0.5;
    const gazeY = clamp((lookUp - lookDown) * 1.25 * eyeSens, -1, 1);

    // Eyebrows: subtract resting deadzone so relaxed brows stay naturally at 0 while raises & furrows stay lively!
    const browUpInner = Math.max(0, (bs.browInnerUp ?? 0) - 0.12);
    const browUpL = Math.max(0, (bs.browOuterUpLeft ?? 0) - 0.12);
    const browUpR = Math.max(0, (bs.browOuterUpRight ?? 0) - 0.12);
    const browDownL = bs.browDownLeft ?? 0;
    const browDownR = bs.browDownRight ?? 0;
    const rawBrowLY = clamp(browUpL * 0.85 + browUpInner * 0.55 - browDownL * 1.85, -1, 1);
    const rawBrowRY = clamp(browUpR * 0.85 + browUpInner * 0.55 - browDownR * 1.85, -1, 1);
    const rawBrowLAngle = clamp(browUpInner * 1.25 - browDownL * 2.0, -1, 1);
    const rawBrowRAngle = clamp(browUpInner * 1.25 - browDownR * 2.0, -1, 1);
    const rawBrowLForm = clamp(browUpL * 0.95 + browUpInner * 0.65 - browDownL * 1.75, -1, 1);
    const rawBrowRForm = clamp(browUpR * 0.95 + browUpInner * 0.65 - browDownR * 1.75, -1, 1);

    // Mouth with clean closed-smile deadzone + responsive sad downward frown
    const mouthClose = bs.mouthClose ?? 0;
    const effectiveJaw = Math.max(0, rawJaw - this.calibration.jawOpen * 0.6 - mouthClose * 0.45);
    const mouthOpenY = effectiveJaw < 0.055 ? 0 : clamp((effectiveJaw - 0.055) * 1.65 * mouthSens, 0, 1);
    const smileAvg = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
    const frownAvg = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
    const lowerShrug = (bs.mouthShrugLower ?? 0) * (1 - clamp(smileAvg * 3, 0, 1));
    const pucker = clamp((bs.mouthPucker ?? 0) * 1.35 * mouthSens, 0, 1);
    const funnel = clamp((bs.mouthFunnel ?? 0) * 1.4 * mouthSens, 0, 1);
    const mouthSide = ((bs.mouthRight ?? 0) - (bs.mouthLeft ?? 0)) * 1.1 * screenRightSign;
    const mouthForm = clamp(
      0.10 + smileAvg * 1.30 - frownAvg * 2.45 * mouthSens - lowerShrug * 0.55 - pucker * 0.45,
      -1,
      1
    );
    const cheekPuff = clamp((bs.cheekPuff ?? 0) * 1.4, 0, 1);
    const cheek = clamp(0.2 + smileAvg * 0.45 + cheekPuff * 0.35, 0, 0.85);

    const target: Partial<ParamValues> = {
      ParamAngleX: yawDeg,
      ParamAngleY: pitchDeg,
      ParamAngleZ: rollDeg,
      ParamBodyAngleX: clamp(yawDeg * 0.38 + posLeanX * 0.5, -15, 15),
      ParamBodyAngleY: clamp(pitchDeg * 0.24, -10, 10),
      ParamBodyAngleZ: clamp(rollDeg * 0.44 + posLeanX * 0.35, -12, 12),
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

    const baseMinCutoff = 0.85 + (1 - config.smoothing) * 4.2;
    const baseBeta = 0.03 + (1 - config.smoothing) * 0.16;

    for (const key of Object.keys(target) as ParamId[]) {
      const val = target[key]!;
      let f = this.filters.get(key);
      const isSnappy = key.includes('Eye') || key.includes('Mouth');
      const minC = isSnappy ? baseMinCutoff * 1.75 : baseMinCutoff;
      const beta = isSnappy ? baseBeta * 1.9 : baseBeta;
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
        fps: this.status.pps || pkt.pps || 60,
        faceDetected: true,
        confidence: 0.99,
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
