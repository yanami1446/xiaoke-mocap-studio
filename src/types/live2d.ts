import type { CharacterId } from '../characters/types';

export type ParamId =
  | 'ParamAngleX'
  | 'ParamAngleY'
  | 'ParamAngleZ'
  | 'ParamEyeLOpen'
  | 'ParamEyeROpen'
  | 'ParamEyeLSmile'
  | 'ParamEyeRSmile'
  | 'ParamEyeBallX'
  | 'ParamEyeBallY'
  | 'ParamEyeStarry'
  | 'ParamEyeXD'
  | 'ParamBrowLY'
  | 'ParamBrowRY'
  | 'ParamBrowLAngle'
  | 'ParamBrowRAngle'
  | 'ParamBrowLForm'
  | 'ParamBrowRForm'
  | 'ParamMouthOpenY'
  | 'ParamMouthForm'
  | 'ParamMouthFunnel'
  | 'ParamMouthPucker'
  | 'ParamMouthX'
  | 'ParamCheekPuff'
  | 'ParamCheek'
  | 'ParamBodyAngleX'
  | 'ParamBodyAngleY'
  | 'ParamBodyAngleZ'
  | 'ParamArmL'
  | 'ParamArmR'
  | 'ParamElbowL'
  | 'ParamElbowR'
  | 'ParamBreath'
  | 'ParamCatEarGlow'
  // Live2D Physics3 Multi-Stage Pendulum Outputs
  | 'ParamHairFront'
  | 'ParamHairSide1'
  | 'ParamHairSide2'
  | 'ParamHairBack1'
  | 'ParamHairBack2'
  | 'ParamAhoge'
  | 'ParamCatEarBounce'
  | 'ParamEyeJellyX'
  | 'ParamEyeJellyY'
  | 'ParamLashWiggle'
  | 'ParamSkirtSway'
  | 'ParamRibbonSway'
  | 'ParamTailSway'
  | 'ParamBustX'
  | 'ParamBustY';

export type ParamGroupId = 'head' | 'eyes' | 'brows' | 'mouth' | 'body' | 'physics';

export interface ParamDefinition {
  id: ParamId;
  label: string;
  labelZh: string;
  group: ParamGroupId;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  unit?: string;
  readOnlyPhysics?: boolean;
}

export type ParamValues = Record<ParamId, number>;

export interface PartRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type {
  CharacterId,
  CharacterPack,
  CharacterRenderConfig,
  ParsedRigManifest as RigManifest,
  RigCapabilities,
} from '../characters/types';

export interface Live2DPartMeta {
  id: string;
  name: string;
  nameZh: string;
  group: 'hair' | 'head' | 'face' | 'accessory' | 'body';
  src: string;
  zIndex: number;
  pivot: [number, number];
  bounds: PartRect;
  meshCols: number;
  meshRows: number;
  visible: boolean;
  opacity: number;
  clipBy?: string;
  /** Keeps this part's `at` point (canvas px) locked onto the live position of the same point on `part`. */
  grip?: PartGrip;
}

export interface PartGrip {
  part: string;
  at: [number, number];
}

export interface ExpressionPreset {
  id: string;
  name: string;
  nameZh: string;
  accent: string;
  description: string;
  params: Partial<ParamValues>;
}

export interface VowelPreset {
  id: 'A' | 'I' | 'U' | 'E' | 'O' | 'REST';
  label: string;
  kana: string;
  params: Partial<ParamValues>;
}

export interface PhysicsConfig {
  enabled: boolean;
  hairStiffness: number;
  hairDamping: number;
  eyeJellyIntensity: number;
  clothIntensity: number;
  earBounce: number;
  /** Bust local mesh-deform physics strength (0 = off). */
  bustIntensity: number;
  /** Bust softness: higher = lower spring rate and less damping (longer, looser jiggle). */
  bustSoftness: number;
  breathEnabled: boolean;
  breathSpeed: number;
  breathAmp: number;
  autoBlink: boolean;
  blinkInterval: number;
  ledPulse: boolean;
}

export interface PhysicsExternalForce {
  gravityX: number;
  gravityY: number;
  impulseX: number;
  impulseY: number;
}

export type TrackingMode = 'manual' | 'cursor' | 'gyro' | 'demo' | 'webcam';
export type TrackingSource = 'webcam' | 'iphone';
export type EyeOverlayMode = 'normal' | 'starry' | 'closed' | 'xd';

export interface IPhoneBridgeStatus {
  connected: boolean;
  receiving: boolean;
  iphoneIp: string;
  iphonePort: number;
  listenPort: number;
  pps: number;
  pcIps: string[];
  lastError: string | null;
}

export interface SharedStudioControl {
  characterId?: CharacterId;
  expressionId?: string;
  partVisibility?: Record<string, boolean>;
  calibrateSeq?: number;
  trackingConfig?: Partial<FaceTrackingConfig>;
}

export interface FaceTrackingConfig {
  mode: TrackingMode;
  mirror: boolean;
  privacyMode: boolean;
  smoothing: number;
  headSensitivity: number;
  eyeSensitivity: number;
  mouthSensitivity: number;
  positionTracking: boolean;
  positionSensitivity: number;
  zoomSensitivity: number;
  showLandmarks: boolean;
  audioLipSync: boolean;
  poseTracking?: boolean;
  /** Resting arm angle offset in degrees (-28° tucked slightly behind back .. +32° spread open). */
  armRestAngle?: number;
  /** Live eye style toggle usable anytime during face tracking or idle mode. */
  eyeOverlayMode?: EyeOverlayMode;
}

export interface TrackedStageTransform {
  /** Relative horizontal offset in clip space (0 = neutral, +right, -left). */
  panX: number;
  /** Relative vertical offset in clip space (0 = neutral, +up, -down). */
  panY: number;
  /** Relative scale multiplier (1 = neutral, >1 closer/larger, <1 farther/smaller). */
  scale: number;
}

export const NEUTRAL_TRACKED_STAGE_TRANSFORM: Readonly<TrackedStageTransform> = Object.freeze({
  panX: 0,
  panY: 0,
  scale: 1,
});

/**
 * Applies a face-tracked stage scale & XY translation on top of the user's manual
 * stage framing (`zoom`, `panX`, `panY`). Scaling `panX`/`panY` by `scale` keeps
 * the currently centered area of the model centered as the user leans closer or farther.
 */
export function applyTrackedStageTransform<T extends { zoom: number; panX: number; panY: number }>(
  base: T,
  transform?: TrackedStageTransform | null
): T {
  if (!transform) return base;
  const rawScale = Number.isFinite(transform.scale) ? transform.scale : 1;
  const scale = Math.max(0.45, Math.min(2.2, rawScale));
  const panX = Number.isFinite(transform.panX) ? transform.panX : 0;
  const panY = Number.isFinite(transform.panY) ? transform.panY : 0;
  if (Math.abs(scale - 1) < 1e-4 && Math.abs(panX) < 1e-4 && Math.abs(panY) < 1e-4) {
    return base;
  }
  return {
    ...base,
    zoom: base.zoom * scale,
    panX: base.panX * scale + panX,
    panY: base.panY * scale + panY,
  };
}

export const DEFAULT_FACE_TRACKING_CONFIG: Readonly<FaceTrackingConfig> = Object.freeze({
  mode: 'cursor',
  mirror: true,
  privacyMode: true,
  smoothing: 0.35,
  headSensitivity: 1.15,
  eyeSensitivity: 1.15,
  mouthSensitivity: 1.15,
  positionTracking: true,
  positionSensitivity: 1.0,
  zoomSensitivity: 1.0,
  showLandmarks: true,
  audioLipSync: false,
  poseTracking: false,
  armRestAngle: 0,
  eyeOverlayMode: 'normal',
});

const VALID_TRACKING_MODES: ReadonlySet<string> = new Set<TrackingMode>([
  'cursor',
  'demo',
  'webcam',
  'manual',
  'gyro',
]);

function isTrackingMode(value: unknown): value is TrackingMode {
  return typeof value === 'string' && VALID_TRACKING_MODES.has(value);
}

/**
 * Merges a partial tracking config update while ignoring `undefined`, `null`,
 * or wrong-typed fields (keeping `privacyMode` safely defaulted across bridge syncs).
 */
export function mergeTrackingConfig(
  base: FaceTrackingConfig,
  patch?: Partial<FaceTrackingConfig> | null
): FaceTrackingConfig {
  if (!patch || typeof patch !== 'object') return { ...base };
  const next: FaceTrackingConfig = { ...base };
  if (isTrackingMode(patch.mode)) next.mode = patch.mode;
  if (typeof patch.mirror === 'boolean') next.mirror = patch.mirror;
  if (typeof patch.privacyMode === 'boolean') next.privacyMode = patch.privacyMode;
  if (typeof patch.smoothing === 'number' && Number.isFinite(patch.smoothing)) {
    next.smoothing = patch.smoothing;
  }
  if (typeof patch.headSensitivity === 'number' && Number.isFinite(patch.headSensitivity)) {
    next.headSensitivity = patch.headSensitivity;
  }
  if (typeof patch.eyeSensitivity === 'number' && Number.isFinite(patch.eyeSensitivity)) {
    next.eyeSensitivity = patch.eyeSensitivity;
  }
  if (typeof patch.mouthSensitivity === 'number' && Number.isFinite(patch.mouthSensitivity)) {
    next.mouthSensitivity = patch.mouthSensitivity;
  }
  if (typeof patch.positionTracking === 'boolean') next.positionTracking = patch.positionTracking;
  if (typeof patch.positionSensitivity === 'number' && Number.isFinite(patch.positionSensitivity)) {
    next.positionSensitivity = patch.positionSensitivity;
  }
  if (typeof patch.zoomSensitivity === 'number' && Number.isFinite(patch.zoomSensitivity)) {
    next.zoomSensitivity = patch.zoomSensitivity;
  }
  if (typeof patch.showLandmarks === 'boolean') next.showLandmarks = patch.showLandmarks;
  if (typeof patch.audioLipSync === 'boolean') next.audioLipSync = patch.audioLipSync;
  if (typeof patch.poseTracking === 'boolean') next.poseTracking = patch.poseTracking;
  if (typeof patch.armRestAngle === 'number' && Number.isFinite(patch.armRestAngle)) {
    next.armRestAngle = Math.max(-28, Math.min(32, patch.armRestAngle));
  }
  if (
    patch.eyeOverlayMode === 'normal' ||
    patch.eyeOverlayMode === 'starry' ||
    patch.eyeOverlayMode === 'closed' ||
    patch.eyeOverlayMode === 'xd'
  ) {
    next.eyeOverlayMode = patch.eyeOverlayMode;
  }
  return next;
}

export function createDefaultTrackingConfig(
  overrides?: Partial<FaceTrackingConfig> | null
): FaceTrackingConfig {
  return mergeTrackingConfig(DEFAULT_FACE_TRACKING_CONFIG, overrides);
}

export interface TrackingTelemetry {
  active: boolean;
  fps: number;
  faceDetected: boolean;
  confidence: number;
  headYaw: number;
  headPitch: number;
  headRoll: number;
  jawOpen: number;
  eyeBlinkL: number;
  eyeBlinkR: number;
  error?: string;
}

export type HoloCardBgPreset =
  | 'crystal_clear'
  | 'prism_cosmos'
  | 'sakura_shrine'
  | 'cyber_holo'
  | 'custom';
export type HoloCardFrameStyle = 'ssr' | 'cyber' | 'minimal' | 'none';
export type HoloCardSubjectMode = 'live2d' | 'imported';
export type HoloCardDisplayMode = 'flat' | 'slab';

export interface HoloCardSettings {
  /** Card physical presentation: classic ultra-thin 2.5D holo card vs 6-sided 3D crystal slab. */
  displayMode: HoloCardDisplayMode;
  /** Signed parallax depth (-3 recessed inside card frame .. +3 pop-out outside card frame). */
  depth: number;
  /** Physical 3D acrylic slab / shadowbox thickness in mm (8..48 in slab mode). */
  thickness: number;
  /** Structural contour glow intensity (0 = off .. 3 = intense HDR bloom). */
  contourGlow: number;
  /** Holographic rainbow foil & sparkle intensity (0 .. 1.5). */
  foilPower: number;
  bgPreset: HoloCardBgPreset;
  frameStyle: HoloCardFrameStyle;
  subjectMode: HoloCardSubjectMode;
  /** When true (default), freezes the character pose cleanly inside the card/acrylic brick. */
  freezeSubject: boolean;
  immersive: boolean;
}

export interface RenderOptions {
  showMeshWireframe: boolean;
  showPivots: boolean;
  showBounds: boolean;
  backgroundStyle: 'studio' | 'transparent' | 'dark' | 'chroma' | 'image' | 'md3';
  backgroundImageUrl?: string | null;
  /** Which MD3 baseline backdrop the 'md3' style shows (an id from src/stage/md3Backdrops.ts). */
  backgroundColorId?: string | null;
  zoom: number;
  panX: number;
  panY: number;
  /** Optional explicit WebGL backing-buffer width in physical pixels (overrides clientWidth * dpr). */
  renderWidth?: number;
  /** Optional explicit WebGL backing-buffer height in physical pixels (overrides clientHeight * dpr). */
  renderHeight?: number;
}

export const PARAM_DEFINITIONS: ParamDefinition[] = [
  // Head
  { id: 'ParamAngleX', label: 'Angle X', labelZh: '左右转 (X)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleY', label: 'Angle Y', labelZh: '上下抬 (Y)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamAngleZ', label: 'Angle Z', labelZh: '倾斜 (Z)', group: 'head', min: -30, max: 30, defaultValue: 0, step: 0.5, unit: '°' },

  // Eyes
  { id: 'ParamEyeLOpen', label: 'Left Eye Open', labelZh: '左眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeROpen', label: 'Right Eye Open', labelZh: '右眼开合', group: 'eyes', min: 0, max: 1.25, defaultValue: 1, step: 0.01 },
  { id: 'ParamEyeLSmile', label: 'Left Eye Smile', labelZh: '左眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeRSmile', label: 'Right Eye Smile', labelZh: '右眼微笑', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallX', label: 'Gaze X', labelZh: '视线水平', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeBallY', label: 'Gaze Y', labelZh: '视线垂直', group: 'eyes', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeStarry', label: 'Starry Eyes', labelZh: '星星眼', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamEyeXD', label: 'XD Eyes (> <)', labelZh: '挤眼笑 (> <)', group: 'eyes', min: 0, max: 1, defaultValue: 0, step: 0.01 },

  // Brows
  { id: 'ParamBrowLY', label: 'Left Brow Y', labelZh: '左眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRY', label: 'Right Brow Y', labelZh: '右眉高低', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLAngle', label: 'Left Brow Angle', labelZh: '左眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRAngle', label: 'Right Brow Angle', labelZh: '右眉倾角', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowLForm', label: 'Left Brow Arch', labelZh: '左眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamBrowRForm', label: 'Right Brow Arch', labelZh: '右眉弯曲', group: 'brows', min: -1, max: 1, defaultValue: 0, step: 0.01 },

  // Mouth
  { id: 'ParamMouthOpenY', label: 'Mouth Open', labelZh: '张口幅度', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthForm', label: 'Mouth Form', labelZh: '嘴角弧度', group: 'mouth', min: -1, max: 1, defaultValue: 0.25, step: 0.01 },
  { id: 'ParamMouthFunnel', label: 'Mouth Funnel', labelZh: '圆唇 (O)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthPucker', label: 'Mouth Pucker', labelZh: '嘟嘴 (U)', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamMouthX', label: 'Mouth X', labelZh: '嘴角偏移', group: 'mouth', min: -1, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheekPuff', label: 'Cheek Puff', labelZh: '鼓腮', group: 'mouth', min: 0, max: 1, defaultValue: 0, step: 0.01 },
  { id: 'ParamCheek', label: 'Cheek Blush', labelZh: '脸颊红晕', group: 'mouth', min: 0, max: 1, defaultValue: 0.22, step: 0.01 },

  // Body & FX
  { id: 'ParamBodyAngleX', label: 'Body X', labelZh: '身体左右转', group: 'body', min: -15, max: 15, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleY', label: 'Body Y', labelZh: '身体前后仰', group: 'body', min: -10, max: 10, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamBodyAngleZ', label: 'Body Z', labelZh: '身体倾斜', group: 'body', min: -12, max: 12, defaultValue: 0, step: 0.5, unit: '°' },
  { id: 'ParamArmL', label: 'Left Arm', labelZh: '左臂抬举', group: 'body', min: -1.2, max: 2.2, defaultValue: 0, step: 0.02 },
  { id: 'ParamArmR', label: 'Right Arm', labelZh: '右臂抬举', group: 'body', min: -1.2, max: 2.2, defaultValue: 0, step: 0.02 },
  { id: 'ParamElbowL', label: 'Left Elbow', labelZh: '左肘弯曲', group: 'body', min: -0.6, max: 1.6, defaultValue: 0, step: 0.02 },
  { id: 'ParamElbowR', label: 'Right Elbow', labelZh: '右肘弯曲', group: 'body', min: -0.6, max: 1.6, defaultValue: 0, step: 0.02 },
  { id: 'ParamBreath', label: 'Breath', labelZh: '呼吸', group: 'body', min: 0, max: 1, defaultValue: 0.5, step: 0.01 },
  { id: 'ParamCatEarGlow', label: 'Cat Ear LED', labelZh: '猫耳灯效', group: 'body', min: 0, max: 1.5, defaultValue: 0.9, step: 0.01 },

  // Physics Outputs
  { id: 'ParamHairFront', label: 'Bangs', labelZh: '前刘海', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide1', label: 'Side Hair Mid', labelZh: '侧发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairSide2', label: 'Side Hair Tip', labelZh: '侧发发梢', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack1', label: 'Back Hair Mid', labelZh: '后发中段', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamHairBack2', label: 'Back Hair Tip', labelZh: '后发发尾', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamAhoge', label: 'Ahoge', labelZh: '呆毛', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamCatEarBounce', label: 'Cat Ear', labelZh: '猫耳弹性', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyX', label: 'Eye Jelly X', labelZh: '眼部高光 X', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamEyeJellyY', label: 'Eye Jelly Y', labelZh: '眼部高光 Y', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamLashWiggle', label: 'Lash Wiggle', labelZh: '睫毛微颤', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamSkirtSway', label: 'Skirt', labelZh: '裙摆', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamRibbonSway', label: 'Ribbon', labelZh: '飘带与腰包', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamTailSway', label: 'Whale Tail', labelZh: '鲸鱼尾摆', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBustX', label: 'Torso Sway X', labelZh: '上身横向随动', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
  { id: 'ParamBustY', label: 'Torso Sway Y', labelZh: '上身纵向随动', group: 'physics', min: -1.2, max: 1.2, defaultValue: 0, step: 0.01, readOnlyPhysics: true },
];

export function createDefaultParams(): ParamValues {
  const out = {} as ParamValues;
  for (const def of PARAM_DEFINITIONS) {
    out[def.id] = def.defaultValue;
  }
  return out;
}

export const VOWEL_PRESETS: VowelPreset[] = [
  { id: 'REST', label: '闭', kana: '–', params: { ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'A', label: 'A', kana: 'あ', params: { ParamMouthOpenY: 0.95, ParamMouthForm: 0.45, ParamMouthFunnel: 0.15, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'I', label: 'I', kana: 'い', params: { ParamMouthOpenY: 0.34, ParamMouthForm: 1.0, ParamMouthFunnel: 0, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'U', label: 'U', kana: 'う', params: { ParamMouthOpenY: 0.42, ParamMouthForm: -0.45, ParamMouthFunnel: 0.55, ParamMouthPucker: 0.92, ParamMouthX: 0 } },
  { id: 'E', label: 'E', kana: 'え', params: { ParamMouthOpenY: 0.62, ParamMouthForm: 0.65, ParamMouthFunnel: 0.05, ParamMouthPucker: 0, ParamMouthX: 0 } },
  { id: 'O', label: 'O', kana: 'お', params: { ParamMouthOpenY: 0.82, ParamMouthForm: -0.35, ParamMouthFunnel: 0.95, ParamMouthPucker: 0.48, ParamMouthX: 0 } },
];

export const EXPRESSION_PRESETS: ExpressionPreset[] = [
  {
    id: 'default',
    name: 'Neutral',
    nameZh: '默认',
    accent: '#2E66E5',
    description: '标准待机表情',
    params: {
      ParamEyeLOpen: 1,
      ParamEyeROpen: 1,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamEyeXD: 0,
      ParamBrowLY: 0,
      ParamBrowRY: 0,
      ParamBrowLAngle: 0,
      ParamBrowRAngle: 0,
      ParamBrowLForm: 0,
      ParamBrowRForm: 0,
      ParamMouthOpenY: 0,
      ParamMouthForm: 0.25,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.22,
      ParamCatEarGlow: 0.9,
    },
  },
  {
    id: 'happy',
    name: 'Happy',
    nameZh: '开心',
    accent: '#3BA0F2',
    description: '元气开口笑',
    params: {
      ParamEyeLOpen: 0.94,
      ParamEyeROpen: 0.94,
      ParamEyeLSmile: 0.72,
      ParamEyeRSmile: 0.72,
      ParamEyeStarry: 0.35,
      ParamEyeXD: 0,
      ParamBrowLY: 0.45,
      ParamBrowRY: 0.45,
      ParamBrowLAngle: 0.22,
      ParamBrowRAngle: 0.22,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.86,
      ParamMouthForm: 1.0,
      ParamMouthFunnel: 0.08,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.85,
      ParamCatEarGlow: 1.38,
    },
  },
  {
    id: 'crescent',
    name: 'Crescent Smile',
    nameZh: '月牙笑',
    accent: '#FB923C',
    description: '弯弯月牙笑眼 + 甜美红晕',
    params: {
      ParamEyeLOpen: 0.0,
      ParamEyeROpen: 0.0,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 1.0,
      ParamEyeStarry: 0,
      ParamEyeXD: 0,
      ParamBrowLY: 0.35,
      ParamBrowRY: 0.35,
      ParamBrowLAngle: 0.18,
      ParamBrowRAngle: 0.18,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.42,
      ParamMouthForm: 0.96,
      ParamMouthFunnel: 0.06,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.88,
      ParamCatEarGlow: 1.25,
    },
  },
  {
    id: 'xd',
    name: 'XD (> <)',
    nameZh: '> < 挤眼笑',
    accent: '#FB7185',
    description: '可爱 > < 挤眼大笑 + 元气张嘴',
    params: {
      ParamEyeLOpen: 0,
      ParamEyeROpen: 0,
      ParamEyeLSmile: 1.0,
      ParamEyeRSmile: 1.0,
      ParamEyeStarry: 0,
      ParamEyeXD: 1.0,
      ParamBrowLY: 0.42,
      ParamBrowRY: 0.42,
      ParamBrowLAngle: 0.25,
      ParamBrowRAngle: 0.25,
      ParamBrowLForm: 0.35,
      ParamBrowRForm: 0.35,
      ParamMouthOpenY: 0.62,
      ParamMouthForm: 0.96,
      ParamMouthFunnel: 0.06,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.90,
      ParamCatEarGlow: 1.38,
    },
  },
  {
    id: 'surprised',
    name: 'Starry / Wow',
    nameZh: '星星眼',
    accent: '#5FD3F3',
    description: '亮晶晶星星眼 + 小圆嘴',
    params: {
      ParamEyeLOpen: 1.2,
      ParamEyeROpen: 1.2,
      ParamEyeLSmile: 0.15,
      ParamEyeRSmile: 0.15,
      ParamEyeStarry: 1.0,
      ParamEyeXD: 0,
      ParamBrowLY: 0.85,
      ParamBrowRY: 0.85,
      ParamBrowLAngle: 0.35,
      ParamBrowRAngle: 0.35,
      ParamBrowLForm: 0.62,
      ParamBrowRForm: 0.62,
      ParamMouthOpenY: 0.72,
      ParamMouthForm: -0.2,
      ParamMouthFunnel: 0.92,
      ParamMouthPucker: 0.55,
      ParamMouthX: 0,
      ParamCheekPuff: 0,
      ParamCheek: 0.58,
      ParamCatEarGlow: 1.5,
    },
  },
  {
    id: 'shy',
    name: 'Shy Pout',
    nameZh: '害羞嘟嘴',
    accent: '#F472B6',
    description: '鼓腮泛红 + 干净小圆嘟嘴',
    params: {
      ParamEyeLOpen: 0.92,
      ParamEyeROpen: 0.92,
      ParamEyeLSmile: 0.22,
      ParamEyeRSmile: 0.22,
      ParamEyeStarry: 0,
      ParamEyeXD: 0,
      ParamBrowLY: 0.18,
      ParamBrowRY: 0.18,
      ParamBrowLAngle: 0.58,
      ParamBrowRAngle: 0.58,
      ParamBrowLForm: 0.42,
      ParamBrowRForm: 0.42,
      ParamMouthOpenY: 0.38,
      ParamMouthForm: -0.45,
      ParamMouthFunnel: 0.48,
      ParamMouthPucker: 0.96,
      ParamMouthX: 0,
      ParamCheekPuff: 0.92,
      ParamCheek: 1.0,
      ParamCatEarGlow: 0.72,
    },
  },
  {
    id: 'frown',
    name: 'Frown',
    nameZh: '委屈撇嘴',
    accent: '#60A5FA',
    description: '嘴角往下撇 + 八字垂眉',
    params: {
      ParamEyeLOpen: 0.82,
      ParamEyeROpen: 0.82,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamEyeXD: 0,
      ParamBrowLY: -0.28,
      ParamBrowRY: -0.28,
      ParamBrowLAngle: 0.82,
      ParamBrowRAngle: 0.82,
      ParamBrowLForm: 0.55,
      ParamBrowRForm: 0.55,
      ParamMouthOpenY: 0,
      ParamMouthForm: -1.0,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0.15,
      ParamCheek: 0.48,
      ParamCatEarGlow: 0.45,
    },
  },
  {
    id: 'angry',
    name: 'Angry',
    nameZh: '生气皱眉',
    accent: '#EF4444',
    description: '紧锁皱眉 + 鼓腮撇嘴',
    params: {
      ParamEyeLOpen: 1.06,
      ParamEyeROpen: 1.06,
      ParamEyeLSmile: 0,
      ParamEyeRSmile: 0,
      ParamEyeStarry: 0,
      ParamEyeXD: 0,
      ParamBrowLY: -0.32,
      ParamBrowRY: -0.32,
      ParamBrowLAngle: -0.92,
      ParamBrowRAngle: -0.92,
      ParamBrowLForm: -0.55,
      ParamBrowRForm: -0.55,
      ParamMouthOpenY: 0,
      ParamMouthForm: -1.0,
      ParamMouthFunnel: 0,
      ParamMouthPucker: 0,
      ParamMouthX: 0,
      ParamCheekPuff: 0.68,
      ParamCheek: 0.76,
      ParamCatEarGlow: 1.4,
    },
  },
];
