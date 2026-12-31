import type { ParamId, ParamValues } from '../types/live2d';
import type { AgentKeyframe } from '../types/agentDriver';
import { evaluateAgentKeyframes } from './agentTimeline';

export interface CuteMotionPreset {
  id: string;
  name: string;
  nameZh: string;
  hotkey: string;
  durationSec: number;
  keyframes: AgentKeyframe[];
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep01(x: number): number {
  const t = clamp(x, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 8 built-in cute motions tailored for frontal 2.5D Xiaoke (gentle natural arms,
 * lively head/body arcs, ahoge bounce, and expressive eyes/brows).
 */
export const CUTE_MOTION_PRESETS: readonly CuteMotionPreset[] = [
  {
    id: 'nod',
    name: 'Happy Nod',
    nameZh: '点头回应',
    hotkey: 'Q',
    durationSec: 1.85,
    keyframes: [
      { t: 0.0, params: { ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleY: 0, ParamEyeLSmile: 0.2, ParamEyeRSmile: 0.2, ParamCheek: 0.35 } },
      { t: 0.26, ease: 'easeInOut', params: { ParamAngleY: -13, ParamAngleZ: 3.5, ParamBodyAngleY: -3.5, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0, ParamMouthForm: 0.9, ParamCheek: 0.65 } },
      { t: 0.56, ease: 'easeOut', params: { ParamAngleY: 4.5, ParamAngleZ: 2.5, ParamBodyAngleY: 1.5, ParamEyeLOpen: 1.02, ParamEyeROpen: 1.02, ParamEyeLSmile: 0.72, ParamEyeRSmile: 0.72, ParamBrowLY: 0.32, ParamBrowRY: 0.32 } },
      { t: 0.88, ease: 'easeInOut', params: { ParamAngleY: -11, ParamAngleZ: -2.5, ParamBodyAngleY: -3.0, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0 } },
      { t: 1.28, ease: 'easeOut', params: { ParamAngleY: 2.5, ParamAngleZ: 0, ParamBodyAngleY: 0.8, ParamEyeLOpen: 1.0, ParamEyeROpen: 1.0, ParamEyeLSmile: 0.55, ParamEyeRSmile: 0.55, ParamMouthForm: 0.75, ParamCheek: 0.55 } },
      { t: 1.85, ease: 'easeOut', params: { ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleY: 0, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamBrowLY: 0, ParamBrowRY: 0, ParamMouthForm: 0.25, ParamCheek: 0.25 } },
    ],
  },
  {
    id: 'tilt_cute',
    name: 'Cute Tilt',
    nameZh: '歪头卖萌',
    hotkey: 'E',
    durationSec: 2.35,
    keyframes: [
      { t: 0.0, params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleZ: 0, ParamEyeStarry: 0 } },
      { t: 0.42, ease: 'easeOut', params: { ParamAngleX: 5.5, ParamAngleY: 3.5, ParamAngleZ: 15.5, ParamBodyAngleZ: 4.8, ParamEyeLOpen: 1.12, ParamEyeROpen: 1.12, ParamEyeStarry: 0.65, ParamBrowLY: 0.48, ParamBrowRY: 0.18, ParamMouthOpenY: 0.22, ParamMouthFunnel: 0.45, ParamCheek: 0.62, ParamArmL: 0.14, ParamArmR: 0.14 } },
      { t: 1.05, ease: 'easeInOut', params: { ParamAngleX: 4.5, ParamAngleY: 4.2, ParamAngleZ: 14.0, ParamBodyAngleZ: 4.2, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 0.85, ParamEyeRSmile: 0.85 } },
      { t: 1.30, ease: 'easeOut', params: { ParamEyeLOpen: 1.1, ParamEyeROpen: 1.1, ParamEyeLSmile: 0.45, ParamEyeRSmile: 0.45, ParamEyeStarry: 0.75, ParamMouthOpenY: 0.12, ParamMouthForm: 0.85 } },
      { t: 1.80, ease: 'easeInOut', params: { ParamAngleX: 3.5, ParamAngleY: 2.0, ParamAngleZ: 12.5, ParamBodyAngleZ: 3.5, ParamEyeStarry: 0.55 } },
      { t: 2.35, ease: 'easeOut', params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamEyeStarry: 0, ParamBrowLY: 0, ParamBrowRY: 0, ParamMouthOpenY: 0, ParamMouthFunnel: 0, ParamMouthForm: 0.25, ParamCheek: 0.22, ParamArmL: 0, ParamArmR: 0 } },
    ],
  },
  {
    id: 'pout_shake',
    name: 'Pout Shake',
    nameZh: '鼓腮摇头',
    hotkey: 'U',
    durationSec: 2.45,
    keyframes: [
      { t: 0.0, params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamCheekPuff: 0, ParamMouthPucker: 0, ParamCheek: 0.25 } },
      { t: 0.35, ease: 'easeOut', params: { ParamAngleX: -12, ParamAngleY: -2.5, ParamAngleZ: 5.5, ParamBodyAngleX: -2.5, ParamBodyAngleZ: 2.2, ParamCheekPuff: 0.95, ParamMouthPucker: 0.72, ParamMouthForm: -0.65, ParamBrowLAngle: 0.48, ParamBrowRAngle: 0.48, ParamBrowLForm: 0.42, ParamBrowRForm: 0.42, ParamCheek: 0.88, ParamEyeBallX: 0.35 } },
      { t: 0.78, ease: 'easeInOut', params: { ParamAngleX: 13, ParamAngleY: -3.0, ParamAngleZ: -5.5, ParamBodyAngleX: 2.5, ParamBodyAngleZ: -2.2, ParamEyeBallX: -0.35 } },
      { t: 1.22, ease: 'easeInOut', params: { ParamAngleX: -10, ParamAngleY: -2.5, ParamAngleZ: 4.5, ParamBodyAngleX: -2.0, ParamBodyAngleZ: 1.8, ParamEyeBallX: 0.28 } },
      { t: 1.62, ease: 'easeInOut', params: { ParamAngleX: 6.5, ParamAngleY: -1.5, ParamAngleZ: -2.5, ParamBodyAngleX: 1.2, ParamBodyAngleZ: -1.0, ParamEyeBallX: -0.15, ParamCheekPuff: 0.85 } },
      { t: 1.96, ease: 'easeOut', params: { ParamAngleX: 0, ParamAngleY: 1.0, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 0.9, ParamEyeRSmile: 0.9, ParamCheekPuff: 0.15, ParamMouthPucker: 0, ParamMouthForm: 0.65, ParamCheek: 0.55 } },
      { t: 2.45, ease: 'easeOut', params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamCheekPuff: 0, ParamMouthForm: 0.25, ParamBrowLAngle: 0, ParamBrowRAngle: 0, ParamBrowLForm: 0, ParamBrowRForm: 0, ParamCheek: 0.22, ParamEyeBallX: 0 } },
    ],
  },
  {
    id: 'sleepy_nod',
    name: 'Sleepy Doze',
    nameZh: '打瞌睡',
    hotkey: 'I',
    durationSec: 3.45,
    keyframes: [
      { t: 0.0, params: { ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleY: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1 } },
      { t: 0.65, ease: 'easeInOut', params: { ParamAngleY: -5.5, ParamAngleZ: -4.5, ParamBodyAngleY: -2.0, ParamEyeLOpen: 0.35, ParamEyeROpen: 0.35, ParamBrowLY: -0.22, ParamBrowRY: -0.22 } },
      { t: 1.25, ease: 'easeInOut', params: { ParamAngleY: -3.0, ParamAngleZ: -3.0, ParamBodyAngleY: -1.2, ParamEyeLOpen: 0.55, ParamEyeROpen: 0.55 } },
      { t: 2.05, ease: 'easeIn', params: { ParamAngleY: -15.5, ParamAngleZ: -10.5, ParamBodyAngleY: -5.5, ParamBodyAngleZ: -2.2, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 0.15, ParamEyeRSmile: 0.15, ParamMouthOpenY: 0.12, ParamMouthFunnel: 0.45, ParamCheek: 0.45 } },
      { t: 2.38, ease: 'easeOut', params: { ParamAngleY: 7.5, ParamAngleZ: 2.5, ParamBodyAngleY: 2.5, ParamBodyAngleZ: 0.8, ParamEyeLOpen: 1.22, ParamEyeROpen: 1.22, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamEyeStarry: 0.35, ParamBrowLY: 0.72, ParamBrowRY: 0.72, ParamMouthOpenY: 0.48, ParamMouthFunnel: 0.78, ParamCheek: 0.65, ParamArmL: 0.18, ParamArmR: 0.18 } },
      { t: 2.85, ease: 'easeInOut', params: { ParamAngleY: 1.5, ParamAngleZ: 0, ParamBodyAngleY: 0.5, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 0.85, ParamEyeRSmile: 0.85, ParamMouthOpenY: 0.1, ParamMouthForm: 0.72, ParamMouthFunnel: 0.1, ParamArmL: 0.05, ParamArmR: 0.05 } },
      { t: 3.45, ease: 'easeOut', params: { ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleY: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamEyeStarry: 0, ParamBrowLY: 0, ParamBrowRY: 0, ParamMouthOpenY: 0, ParamMouthFunnel: 0, ParamMouthForm: 0.25, ParamCheek: 0.22, ParamArmL: 0, ParamArmR: 0 } },
    ],
  },
  {
    id: 'greet_wave',
    name: 'Cheerful Greet',
    nameZh: '元气打招呼',
    hotkey: 'J',
    durationSec: 2.45,
    keyframes: [
      { t: 0.0, params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleZ: 0, ParamArmL: 0, ParamArmR: 0 } },
      { t: 0.40, ease: 'easeOut', params: { ParamAngleX: 6.5, ParamAngleY: 4.0, ParamAngleZ: -7.5, ParamBodyAngleX: 3.5, ParamBodyAngleZ: -3.2, ParamEyeLOpen: 0.0, ParamEyeROpen: 1.08, ParamEyeLSmile: 1.0, ParamEyeRSmile: 0.45, ParamEyeStarry: 0.35, ParamBrowLY: 0.35, ParamBrowRY: 0.45, ParamMouthOpenY: 0.62, ParamMouthForm: 0.95, ParamCheek: 0.72, ParamArmL: 0.34, ParamArmR: 0.14 } },
      { t: 0.85, ease: 'easeInOut', params: { ParamAngleZ: -5.0, ParamBodyAngleZ: -2.0, ParamArmL: 0.18, ParamArmR: 0.24 } },
      { t: 1.30, ease: 'easeInOut', params: { ParamAngleZ: -8.5, ParamBodyAngleZ: -3.8, ParamArmL: 0.36, ParamArmR: 0.12 } },
      { t: 1.80, ease: 'easeInOut', params: { ParamAngleX: 3.0, ParamAngleY: 2.0, ParamAngleZ: -3.0, ParamBodyAngleX: 1.5, ParamBodyAngleZ: -1.2, ParamEyeLOpen: 1.0, ParamEyeROpen: 1.0, ParamEyeLSmile: 0.65, ParamEyeRSmile: 0.65, ParamMouthOpenY: 0.3, ParamArmL: 0.12, ParamArmR: 0.08 } },
      { t: 2.45, ease: 'easeOut', params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamEyeStarry: 0, ParamBrowLY: 0, ParamBrowRY: 0, ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamCheek: 0.22, ParamArmL: 0, ParamArmR: 0 } },
    ],
  },
  {
    id: 'think_look',
    name: 'Think & Aha',
    nameZh: '思考恍然',
    hotkey: 'K',
    durationSec: 2.65,
    keyframes: [
      { t: 0.0, params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamEyeBallX: 0, ParamEyeBallY: 0 } },
      { t: 0.45, ease: 'easeOut', params: { ParamAngleX: -10.5, ParamAngleY: 6.5, ParamAngleZ: -8.5, ParamBodyAngleX: -3.2, ParamBodyAngleZ: -2.4, ParamEyeBallX: -0.62, ParamEyeBallY: 0.45, ParamEyeLOpen: 0.85, ParamEyeROpen: 0.85, ParamBrowLY: 0.28, ParamBrowRY: -0.18, ParamMouthForm: -0.25, ParamMouthPucker: 0.28 } },
      { t: 1.35, ease: 'easeInOut', params: { ParamAngleX: -12.0, ParamAngleY: 7.5, ParamAngleZ: -9.5, ParamEyeBallX: -0.55, ParamEyeBallY: 0.52 } },
      { t: 1.78, ease: 'easeOut', params: { ParamAngleX: 2.5, ParamAngleY: 3.5, ParamAngleZ: 3.5, ParamBodyAngleX: 1.2, ParamBodyAngleZ: 1.2, ParamEyeBallX: 0, ParamEyeBallY: 0.05, ParamEyeLOpen: 1.18, ParamEyeROpen: 1.18, ParamEyeLSmile: 0.45, ParamEyeRSmile: 0.45, ParamEyeStarry: 0.95, ParamBrowLY: 0.65, ParamBrowRY: 0.65, ParamMouthOpenY: 0.55, ParamMouthForm: 0.85, ParamMouthPucker: 0, ParamCheek: 0.65, ParamArmL: 0.22, ParamArmR: 0.22 } },
      { t: 2.65, ease: 'easeOut', params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamEyeStarry: 0, ParamBrowLY: 0, ParamBrowRY: 0, ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamCheek: 0.22, ParamArmL: 0, ParamArmR: 0 } },
    ],
  },
  {
    id: 'bow_thanks',
    name: 'Thankful Bow',
    nameZh: '鞠躬致谢',
    hotkey: 'O',
    durationSec: 2.40,
    keyframes: [
      { t: 0.0, params: { ParamAngleY: 0, ParamBodyAngleY: 0, ParamEyeLSmile: 0, ParamEyeRSmile: 0 } },
      { t: 0.55, ease: 'easeInOut', params: { ParamAngleY: -20.0, ParamBodyAngleY: -9.0, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0, ParamMouthForm: 0.85, ParamCheek: 0.68, ParamArmL: -0.14, ParamArmR: -0.14 } },
      { t: 1.35, ease: 'easeInOut', params: { ParamAngleY: -19.0, ParamBodyAngleY: -8.5, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0 } },
      { t: 1.92, ease: 'easeOut', params: { ParamAngleY: 3.0, ParamBodyAngleY: 1.2, ParamEyeLOpen: 1.04, ParamEyeROpen: 1.04, ParamEyeLSmile: 0.65, ParamEyeRSmile: 0.65, ParamEyeStarry: 0.35, ParamMouthOpenY: 0.32, ParamMouthForm: 0.92, ParamCheek: 0.62, ParamArmL: 0.08, ParamArmR: 0.08 } },
      { t: 2.40, ease: 'easeOut', params: { ParamAngleY: 0, ParamBodyAngleY: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamEyeStarry: 0, ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamCheek: 0.22, ParamArmL: 0, ParamArmR: 0 } },
    ],
  },
  {
    id: 'happy_sway',
    name: 'Happy Sway',
    nameZh: '开心晃悠',
    hotkey: 'B',
    durationSec: 2.80,
    keyframes: [
      { t: 0.0, params: { ParamAngleX: 0, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0 } },
      { t: 0.45, ease: 'easeInOut', params: { ParamAngleX: 8.5, ParamAngleY: 3.5, ParamAngleZ: 10.5, ParamBodyAngleX: 5.5, ParamBodyAngleZ: 6.2, ParamEyeLOpen: 0.0, ParamEyeROpen: 0.0, ParamEyeLSmile: 1.0, ParamEyeRSmile: 1.0, ParamMouthOpenY: 0.48, ParamMouthForm: 0.95, ParamCheek: 0.82, ParamArmL: 0.22, ParamArmR: -0.06 } },
      { t: 1.15, ease: 'easeInOut', params: { ParamAngleX: -8.5, ParamAngleY: 2.5, ParamAngleZ: -10.5, ParamBodyAngleX: -5.5, ParamBodyAngleZ: -6.2, ParamArmL: -0.06, ParamArmR: 0.22 } },
      { t: 1.85, ease: 'easeInOut', params: { ParamAngleX: 7.5, ParamAngleY: 3.0, ParamAngleZ: 9.0, ParamBodyAngleX: 4.8, ParamBodyAngleZ: 5.2, ParamArmL: 0.20, ParamArmR: -0.05 } },
      { t: 2.35, ease: 'easeOut', params: { ParamAngleX: -3.0, ParamAngleY: 1.5, ParamAngleZ: -3.5, ParamBodyAngleX: -1.8, ParamBodyAngleZ: -2.0, ParamEyeLOpen: 1.04, ParamEyeROpen: 1.04, ParamEyeLSmile: 0.55, ParamEyeRSmile: 0.55, ParamEyeStarry: 0.45, ParamMouthOpenY: 0.18 } },
      { t: 2.80, ease: 'easeOut', params: { ParamAngleX: 0, ParamAngleY: 0, ParamAngleZ: 0, ParamBodyAngleX: 0, ParamBodyAngleZ: 0, ParamEyeLOpen: 1, ParamEyeROpen: 1, ParamEyeLSmile: 0, ParamEyeRSmile: 0, ParamEyeStarry: 0, ParamMouthOpenY: 0, ParamMouthForm: 0.25, ParamCheek: 0.22, ParamArmL: 0, ParamArmR: 0 } },
    ],
  },
];

/**
 * Smoothly blends a playing cute motion onto `working` with fade-in/out envelope,
 * while preserving live speaking mouth opening when the user is talking!
 */
export function blendCuteMotionInto(
  working: ParamValues,
  preset: CuteMotionPreset,
  elapsedSec: number,
  isLiveTalking: boolean
): boolean {
  if (elapsedSec < 0 || elapsedSec >= preset.durationSec) return false;
  const fadeIn = smoothstep01(elapsedSec / 0.20);
  const fadeOut = smoothstep01((preset.durationSec - elapsedSec) / 0.28);
  const env = fadeIn * fadeOut;
  if (env <= 1e-4) return true;

  const sampled = evaluateAgentKeyframes(preset.keyframes, elapsedSec);
  const talkGuard = isLiveTalking ? smoothstep01((working.ParamMouthOpenY - 0.08) / 0.25) : 0;

  for (const [k, rawVal] of Object.entries(sampled)) {
    if (typeof rawVal !== 'number' || !Number.isFinite(rawVal)) continue;
    const key = k as ParamId;
    if (key === 'ParamMouthOpenY' || key === 'ParamMouthFunnel' || key === 'ParamMouthPucker') {
      working[key] = lerp(working[key], rawVal, env * (1 - talkGuard));
    } else if (key === 'ParamMouthForm') {
      working[key] = lerp(working[key], rawVal, env * (1 - talkGuard * 0.55));
    } else {
      working[key] = lerp(working[key], rawVal, env);
    }
  }
  return true;
}

const BROW_KEYS: readonly ParamId[] = [
  'ParamBrowLY', 'ParamBrowRY', 'ParamBrowLAngle', 'ParamBrowRAngle', 'ParamBrowLForm', 'ParamBrowRForm',
];

/**
 * Overlays a selected expression preset cleanly during live webcam / iPhone tracking
 * (inspired by Xiaoke 1.4): keeps real head turn, gaze, real blinks, and live talking jaw!
 */
export function blendExpressionOverTracking(
  working: ParamValues,
  presetParams: Partial<ParamValues>
): void {
  for (const key of BROW_KEYS) {
    const v = presetParams[key];
    if (typeof v === 'number') working[key] = lerp(working[key], v, 0.85);
  }
  for (const side of ['L', 'R'] as const) {
    const openKey = `ParamEye${side}Open` as ParamId;
    const smileKey = `ParamEye${side}Smile` as ParamId;
    const pOpen = presetParams[openKey];
    const pSmile = presetParams[smileKey];
    if (typeof pOpen === 'number') {
      // Multiply so real user blinks still close the eye, while Wink/Crescent closes it cleanly
      working[openKey] = clamp(working[openKey] * clamp(pOpen, 0, 1.25), 0, 1.25);
    }
    if (typeof pSmile === 'number') {
      working[smileKey] = lerp(working[smileKey], pSmile, 0.9);
    }
  }
  if (typeof presetParams.ParamEyeStarry === 'number') {
    working.ParamEyeStarry = Math.max(working.ParamEyeStarry, presetParams.ParamEyeStarry);
  }
  working.ParamEyeXD = typeof presetParams.ParamEyeXD === 'number' ? presetParams.ParamEyeXD : 0;
  if (typeof presetParams.ParamCheek === 'number') {
    working.ParamCheek = lerp(working.ParamCheek, presetParams.ParamCheek, 0.92);
  }
  if (typeof presetParams.ParamCheekPuff === 'number') {
    working.ParamCheekPuff = lerp(working.ParamCheekPuff, presetParams.ParamCheekPuff, 0.92);
  }
  if (typeof presetParams.ParamMouthForm === 'number') {
    working.ParamMouthForm = lerp(working.ParamMouthForm, presetParams.ParamMouthForm, 0.78);
  }
  if (typeof presetParams.ParamMouthX === 'number') {
    working.ParamMouthX = lerp(working.ParamMouthX, presetParams.ParamMouthX, 0.62);
  }
  const relaxMouth = 1 - 0.82 * clamp((working.ParamMouthOpenY - 0.06) * 2, 0, 1);
  if (typeof presetParams.ParamMouthPucker === 'number') {
    working.ParamMouthPucker = lerp(working.ParamMouthPucker, presetParams.ParamMouthPucker, 0.7 * relaxMouth);
  }
  if (typeof presetParams.ParamMouthFunnel === 'number') {
    working.ParamMouthFunnel = lerp(working.ParamMouthFunnel, presetParams.ParamMouthFunnel, 0.7 * relaxMouth);
  }
}
