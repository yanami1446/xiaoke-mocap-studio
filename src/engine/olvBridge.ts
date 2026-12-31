/**
 * Open-LLM-VTuber (OLV) WebSocket Bridge for Xiaoke 3.0 Studio
 *
 * Connects directly to an Open-LLM-VTuber backend (`ws://127.0.0.1:12393/client-ws`),
 * handles bidirectional text & push-to-talk ASR voice turns, persona switching,
 * Neuro-style proactive speech, instant barge-in interruption, and drives Xiaoke 2.7's
 * 57-layer Live2D model with:
 * - High-precision AIUEO viseme + WebAudio DSP / FFT formant lip-sync
 * - Automatic 8-expression, 4-eye-mode, 8-cute-motion, and lab-coat dispatch
 * - Organic thinking / speaking procedural micro-motions with smooth blend-out
 * - Mixed audio MediaStream output for one-click transparent WebM / MP4 recording
 */

import {
  analyzeAudioBuffer,
  alignTimelineToAudio,
  extractLiveFormantCues,
  sampleAudioFrame,
  type AudioLipAnalysis,
} from './audioLipSync';
import {
  buildVisemeTimeline,
  findSegmentAt,
  type Viseme,
  type VisemeTimeline,
} from './viseme';
import { sampleSemanticStateMotion } from './agentTimeline';
import type { EyeOverlayMode, ParamId, ParamValues } from '../types/live2d';

export type OlvConnState = 'disconnected' | 'connecting' | 'connected' | 'error';
export type OlvPhase = 'idle' | 'thinking' | 'speaking';

export interface OlvConfigFile {
  filename: string;
  label: string;
}

export interface OlvChatMessage {
  id: string;
  role: 'user' | 'ai' | 'system';
  name: string;
  text: string;
  tags?: string[];
  ts: number;
}

export interface OlvSnapshot {
  wsUrl: string;
  connState: OlvConnState;
  phase: OlvPhase;
  confName: string;
  confUid: string;
  configs: OlvConfigFile[];
  activeSubtitle: string;
  activeSpeaker: string;
  lastTags: string[];
  messages: OlvChatMessage[];
  micRecording: boolean;
  errorText: string;
  queueLength: number;
}

export interface OlvActionCallbacks {
  onExpression: (expressionId: string) => void;
  onMotion: (motionId: string) => void;
  onEyeMode: (eyeMode: EyeOverlayMode) => void;
  onCoat?: (worn: boolean) => void;
  onToast?: (msg: string) => void;
}

interface MouthShape {
  open: number;
  form: number;
  funnel: number;
  pucker: number;
}

const VISEME_SHAPES: Record<Viseme, MouthShape> = {
  REST: { open: 0, form: 0.25, funnel: 0, pucker: 0 },
  A: { open: 0.95, form: 0.45, funnel: 0.15, pucker: 0 },
  I: { open: 0.34, form: 1.0, funnel: 0, pucker: 0 },
  U: { open: 0.42, form: -0.45, funnel: 0.55, pucker: 0.92 },
  E: { open: 0.62, form: 0.65, funnel: 0.05, pucker: 0 },
  O: { open: 0.82, form: -0.35, funnel: 0.95, pucker: 0.48 },
};

const TAG_LABELS_ZH: Record<string, string> = {
  'expr:default': '默认',
  'expr:happy': '开心',
  'expr:crescent': '月牙笑',
  'expr:xd': '> < 挤眼笑',
  'expr:surprised': '星星眼',
  'expr:shy': '害羞嘟嘴',
  'expr:frown': '委屈撇嘴',
  'expr:angry': '生气皱眉',
  'motion:nod': '点头',
  'motion:tilt_cute': '歪头卖萌',
  'motion:pout_shake': '鼓腮摇头',
  'motion:sleepy_nod': '打瞌睡',
  'motion:greet_wave': '打招呼',
  'motion:think_look': '思考恍然',
  'motion:bow_thanks': '鞠躬致谢',
  'motion:happy_sway': '开心晃悠',
  'eye:starry': '星星眼',
  'eye:xd': '> < 眼',
  'eye:closed': '闭眼',
  'eye:normal': '正常眼',
  'coat:on': '穿白大褂',
  'coat:off': '脱白大褂',
};

const ALIAS_MAP: Record<string, string> = {
  neutral: 'expr:default',
  default: 'expr:default',
  happy: 'expr:happy',
  joy: 'expr:happy',
  smile: 'expr:happy',
  crescent: 'expr:crescent',
  smirk: 'expr:crescent',
  xd: 'expr:xd',
  laugh: 'expr:xd',
  surprise: 'expr:surprised',
  surprised: 'expr:surprised',
  starry: 'expr:surprised',
  shy: 'expr:shy',
  pout: 'expr:shy',
  blush: 'expr:shy',
  sad: 'expr:frown',
  sadness: 'expr:frown',
  frown: 'expr:frown',
  fear: 'expr:frown',
  angry: 'expr:angry',
  anger: 'expr:angry',
  disgust: 'expr:angry',
  nod: 'motion:nod',
  tilt: 'motion:tilt_cute',
  tilt_cute: 'motion:tilt_cute',
  shake: 'motion:pout_shake',
  pout_shake: 'motion:pout_shake',
  sleepy: 'motion:sleepy_nod',
  sleepy_nod: 'motion:sleepy_nod',
  greet: 'motion:greet_wave',
  greet_wave: 'motion:greet_wave',
  wave: 'motion:greet_wave',
  think: 'motion:think_look',
  think_look: 'motion:think_look',
  bow: 'motion:bow_thanks',
  bow_thanks: 'motion:bow_thanks',
  sway: 'motion:happy_sway',
  happy_sway: 'motion:happy_sway',
};

const DEFAULT_WS_URL = 'ws://127.0.0.1:12393/client-ws';
const STORAGE_URL_KEY = 'xiaoke.olv.wsUrl.v3';
const BLEND_OUT_SEC = 0.35;
const MAX_CHAT_MESSAGES = 60;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  const cleaned = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const bin = atob(cleaned);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate || input.length === 0) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const i0 = Math.min(input.length - 1, Math.floor(pos));
    const i1 = Math.min(input.length - 1, i0 + 1);
    const frac = pos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

function normalizeTagToken(raw: unknown): string | null {
  if (typeof raw === 'number') {
    const byIndex = ['expr:default', 'expr:frown', 'expr:angry', 'expr:happy'];
    return byIndex[raw] ?? null;
  }
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (
    trimmed.startsWith('expr:') ||
    trimmed.startsWith('motion:') ||
    trimmed.startsWith('eye:') ||
    trimmed.startsWith('coat:')
  ) {
    return trimmed;
  }
  return ALIAS_MAP[trimmed] ?? null;
}

interface QueuedAudioItem {
  audioBase64: string | null;
  volumes: number[];
  sliceLengthMs: number;
  text: string;
  speaker: string;
  tags: string[];
}

interface ActivePlayback {
  item: QueuedAudioItem;
  startedAtPerf: number;
  audioStartCtxTime: number;
  durationMs: number;
  source: AudioBufferSourceNode | null;
  analysis: AudioLipAnalysis | null;
  timeline: VisemeTimeline | null;
  silentTimer: number | null;
}

export class OlvBridgeEngine {
  private readonly callbacks: OlvActionCallbacks;
  private readonly listeners = new Set<() => void>();

  private ws: WebSocket | null = null;
  private wsUrl: string;
  private connState: OlvConnState = 'disconnected';
  private phase: OlvPhase = 'idle';
  private phaseStartedAt = performance.now();
  private confName = '南小科·元气主播';
  private confUid = '';
  private configs: OlvConfigFile[] = [];
  private activeSubtitle = '';
  private activeSpeaker = '南小科';
  private lastTags: string[] = [];
  private messages: OlvChatMessage[] = [];
  private errorText = '';

  private queue: QueuedAudioItem[] = [];
  private active: ActivePlayback | null = null;
  private playSeq = 0;
  private backendSynthDone = false;
  private currentTurnAiMsgId: string | null = null;
  private heardTextThisTurn = '';

  // Web Audio playback + FFT formant bus
  private audioCtx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqDb: Float32Array<ArrayBuffer> | null = null;

  // Mouth & procedural motion smoothing
  private readonly mouth: MouthShape = { ...VISEME_SHAPES.REST };
  private speechEnergy = 0;
  private lastHeadParams: Partial<Record<ParamId, number>> = {};
  private blendOutParams: Partial<Record<ParamId, number>> | null = null;
  private blendOutRemaining = 0;

  // Push-to-talk microphone capture -> 16 kHz Float32 PCM chunks to OLV ASR
  private micRecording = false;
  private micStream: MediaStream | null = null;
  private micCtx: AudioContext | null = null;
  private micNode: ScriptProcessorNode | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;

  private snapshot: OlvSnapshot;

  constructor(callbacks: OlvActionCallbacks) {
    this.callbacks = callbacks;
    let savedUrl = DEFAULT_WS_URL;
    try {
      const stored = window.localStorage.getItem(STORAGE_URL_KEY);
      if (stored && /^wss?:\/\//i.test(stored)) savedUrl = stored;
    } catch {
      // ignore storage errors
    }
    this.wsUrl = savedUrl;
    this.snapshot = this.buildSnapshot();
  }

  public readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  public readonly getSnapshot = (): OlvSnapshot => this.snapshot;

  public isSpeaking(): boolean {
    return this.active !== null || this.phase === 'speaking';
  }

  public isBusy(): boolean {
    return this.active !== null || this.phase !== 'idle' || this.blendOutRemaining > 0;
  }

  public getLiveJaw(): number {
    return this.active ? this.mouth.open : 0;
  }

  /**
   * Creates a dedicated WebAudio MediaStream carrying all AI TTS playback audio
   * (plus an inaudible keep-alive oscillator so Chromium MediaRecorder never drops
   * the audio track during leading silence before the AI starts speaking).
   * Always call `release()` when recording stops.
   */
  public createRecordingAudioStream(extraMicStream?: MediaStream | null): {
    stream: MediaStream;
    release: () => void;
  } | null {
    const ctx = this.ensureAudioContext();
    if (!ctx || !this.analyser) return null;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const dest = ctx.createMediaStreamDestination();
    this.analyser.connect(dest);

    // Keep-alive ultra-quiet signal so Chromium muxes continuous audio timestamps from t=0
    const keepOsc = ctx.createOscillator();
    const keepGain = ctx.createGain();
    keepOsc.frequency.value = 1;
    keepGain.gain.value = 0.000001;
    keepOsc.connect(keepGain);
    keepGain.connect(dest);
    keepOsc.start();

    let micSrc: MediaStreamAudioSourceNode | null = null;
    if (extraMicStream && extraMicStream.getAudioTracks().length > 0) {
      try {
        micSrc = ctx.createMediaStreamSource(extraMicStream);
        micSrc.connect(dest);
      } catch {
        micSrc = null;
      }
    }

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      try {
        this.analyser?.disconnect(dest);
      } catch {
        // ignore
      }
      try {
        micSrc?.disconnect();
      } catch {
        // ignore
      }
      try {
        keepOsc.stop();
        keepOsc.disconnect();
        keepGain.disconnect();
      } catch {
        // ignore
      }
      dest.stream.getTracks().forEach((t) => t.stop());
    };

    return { stream: dest.stream, release };
  }

  public setWsUrl(url: string): void {
    const clean = url.trim() || DEFAULT_WS_URL;
    this.wsUrl = clean;
    try {
      window.localStorage.setItem(STORAGE_URL_KEY, clean);
    } catch {
      // ignore
    }
    this.emit();
  }

  public connect(explicitUrl?: string): void {
    if (explicitUrl) this.setWsUrl(explicitUrl);
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.ensureAudioContext();
    this.connState = 'connecting';
    this.errorText = '';
    this.emit();

    try {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;

      ws.addEventListener('open', () => {
        if (this.ws !== ws) return;
        this.connState = 'connected';
        this.errorText = '';
        this.emit();
        this.sendJson({ type: 'fetch-configs' });
      });

      ws.addEventListener('message', (ev) => {
        if (this.ws !== ws || typeof ev.data !== 'string') return;
        this.handleServerMessage(ev.data);
      });

      ws.addEventListener('close', () => {
        if (this.ws !== ws) return;
        this.ws = null;
        this.stopMicRecording(false);
        this.stopPlayback(false);
        this.setPhase('idle');
        if (this.connState !== 'error') {
          this.connState = 'disconnected';
        }
        this.emit();
      });

      ws.addEventListener('error', () => {
        if (this.ws !== ws) return;
        this.connState = 'error';
        this.errorText = '无法连接 Open-LLM-VTuber 后端（请确认 12393 端口已启动）';
        this.emit();
      });
    } catch {
      this.connState = 'error';
      this.errorText = 'WebSocket 地址格式无效';
      this.emit();
    }
  }

  public disconnect(): void {
    this.stopMicRecording(false);
    this.stopPlayback(false);
    this.setPhase('idle');
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.connState = 'disconnected';
    this.errorText = '';
    this.emit();
  }

  public sendText(rawText: string): boolean {
    const text = rawText.trim();
    if (!text) return false;
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.errorText = '尚未连接到 Open-LLM-VTuber 后端';
      this.emit();
      return false;
    }
    this.ensureAudioContext();
    if (this.active || this.queue.length > 0 || this.phase !== 'idle') {
      this.interrupt();
    }
    this.pushMessage('user', '我', text);
    this.currentTurnAiMsgId = null;
    this.heardTextThisTurn = '';
    this.backendSynthDone = false;
    this.errorText = '';
    this.setPhase('thinking');
    this.sendJson({ type: 'text-input', text });
    this.emit();
    return true;
  }

  public sendProactiveSpeak(): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.errorText = '请先连接 Open-LLM-VTuber 后端';
      this.emit();
      return false;
    }
    this.ensureAudioContext();
    if (this.active || this.queue.length > 0) this.interrupt();
    this.currentTurnAiMsgId = null;
    this.heardTextThisTurn = '';
    this.backendSynthDone = false;
    this.setPhase('thinking');
    this.sendJson({ type: 'ai-speak-signal' });
    this.emit();
    return true;
  }

  public interrupt(): void {
    const heard = this.heardTextThisTurn.trim();
    this.stopPlayback(true);
    this.backendSynthDone = false;
    this.currentTurnAiMsgId = null;
    this.setPhase('idle');
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.sendJson({ type: 'interrupt-signal', text: heard });
    }
    this.emit();
  }

  public switchConfig(filename: string): void {
    if (!filename || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.interrupt();
    this.sendJson({ type: 'switch-config', file: filename });
    this.pushMessage('system', '系统', `正在切换人设：${filename}`);
    this.emit();
  }

  public newConversation(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.interrupt();
    this.messages = [];
    this.activeSubtitle = '';
    this.lastTags = [];
    this.sendJson({ type: 'create-new-history' });
    this.pushMessage('system', '系统', '已开启全新对话记忆');
    this.emit();
  }

  public async toggleMicRecording(): Promise<void> {
    if (this.micRecording) {
      this.stopMicRecording(true);
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      this.errorText = '请先连接 Open-LLM-VTuber 后端再使用语音对话';
      this.emit();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      this.errorText = '当前浏览器不支持麦克风采集';
      this.emit();
      return;
    }
    this.ensureAudioContext();
    if (this.active || this.queue.length > 0) {
      this.interrupt();
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        video: false,
      });
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const micCtx = new AudioCtor({ sampleRate: 16000 });
      await micCtx.resume().catch(() => undefined);
      const src = micCtx.createMediaStreamSource(stream);
      const proc = micCtx.createScriptProcessor(4096, 1, 1);

      proc.onaudioprocess = (ev) => {
        if (!this.micRecording || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        const raw = ev.inputBuffer.getChannelData(0);
        const resampled = resampleLinear(raw, micCtx.sampleRate, 16000);
        this.sendJson({ type: 'mic-audio-data', audio: Array.from(resampled) });
      };

      src.connect(proc);
      proc.connect(micCtx.destination);

      this.micStream = stream;
      this.micCtx = micCtx;
      this.micSource = src;
      this.micNode = proc;
      this.micRecording = true;
      this.errorText = '';
      this.emit();
    } catch {
      this.errorText = '麦克风权限被拒绝或设备不可用';
      this.emit();
    }
  }

  public stopMicRecording(sendEndSignal: boolean): void {
    const wasRecording = this.micRecording;
    this.micRecording = false;
    try {
      this.micNode?.disconnect();
      this.micSource?.disconnect();
    } catch {
      // ignore
    }
    this.micNode = null;
    this.micSource = null;
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.micCtx) {
      void this.micCtx.close().catch(() => undefined);
      this.micCtx = null;
    }
    if (wasRecording && sendEndSignal && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.currentTurnAiMsgId = null;
      this.heardTextThisTurn = '';
      this.backendSynthDone = false;
      this.setPhase('thinking');
      this.sendJson({ type: 'mic-audio-end' });
    }
    if (wasRecording) this.emit();
  }

  /**
   * Called once per frame inside DeskStudio's 60 FPS animation loop (right before physics).
   * Returns true if mouth parameters were actively driven by AI speech this frame.
   */
  public sample(
    working: ParamValues,
    dt: number,
    options: { faceTrackingActive: boolean; motionActive: boolean }
  ): boolean {
    const safeDt = clamp(dt, 0.001, 0.1);
    const now = performance.now();
    let drivingMouth = false;

    // 1. Active audio segment -> high-precision AIUEO + FFT formant lip sync
    if (this.active) {
      const act = this.active;
      const elapsedMs =
        act.source && this.audioCtx
          ? Math.max(0, (this.audioCtx.currentTime - act.audioStartCtxTime) * 1000)
          : Math.max(0, now - act.startedAtPerf);

      let energy = 0;
      let sibilant = 0;
      let voiced = false;

      if (act.analysis) {
        const frame = sampleAudioFrame(act.analysis, elapsedMs + 15);
        energy = frame.energy;
        sibilant = frame.sibilant;
        voiced = frame.voiced;
      } else if (act.item.volumes.length > 0) {
        const idx = Math.floor(elapsedMs / Math.max(10, act.item.sliceLengthMs));
        const vol = act.item.volumes[clamp(idx, 0, act.item.volumes.length - 1)] ?? 0;
        energy = clamp(vol, 0, 1);
        voiced = energy > 0.06;
      }

      let target: MouthShape = { ...VISEME_SHAPES.REST };
      if (act.timeline && voiced) {
        const seg = findSegmentAt(act.timeline, elapsedMs);
        if (seg && seg.viseme !== 'REST') {
          target = { ...VISEME_SHAPES[seg.viseme] };
        } else {
          target = { ...VISEME_SHAPES.A, open: 0.65 };
        }
      } else if (voiced) {
        target = { open: 0.78, form: 0.3, funnel: 0.12, pucker: 0 };
      }

      // Live 2048-pt FFT formant refinement
      if (this.analyser && this.freqDb && this.audioCtx && voiced) {
        this.analyser.getFloatFrequencyData(this.freqDb);
        const cues = extractLiveFormantCues(this.freqDb, this.audioCtx.sampleRate);
        if (cues.confidence > 0.12) {
          target.form = clamp(target.form * 0.7 + cues.formBias * 0.45, -1, 1);
          target.funnel = clamp(target.funnel * 0.75 + cues.roundBias * 0.35, 0, 1);
          sibilant = Math.max(sibilant, cues.sibilance);
        }
      }

      const openScale = voiced ? clamp(0.22 + energy * 0.88, 0, 1) * (1 - sibilant * 0.48) : 0;
      const goalOpen = clamp(target.open * openScale, 0, 0.96);
      const goalForm = voiced ? target.form : 0.25;
      const goalFunnel = voiced ? target.funnel * openScale : 0;
      const goalPucker = voiced ? target.pucker * openScale : 0;

      const openAlpha = 1 - Math.exp(-(goalOpen > this.mouth.open ? 24 : 15) * safeDt);
      const shapeAlpha = 1 - Math.exp(-16 * safeDt);
      this.mouth.open = lerp(this.mouth.open, goalOpen, openAlpha);
      this.mouth.form = lerp(this.mouth.form, goalForm, shapeAlpha);
      this.mouth.funnel = lerp(this.mouth.funnel, goalFunnel, shapeAlpha);
      this.mouth.pucker = lerp(this.mouth.pucker, goalPucker, shapeAlpha);
      this.speechEnergy = lerp(this.speechEnergy, energy, 1 - Math.exp(-12 * safeDt));

      working.ParamMouthOpenY = this.mouth.open;
      working.ParamMouthForm = lerp(working.ParamMouthForm, this.mouth.form, voiced ? 0.85 : 0.35);
      working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel * 0.3, this.mouth.funnel);
      working.ParamMouthPucker = Math.max(working.ParamMouthPucker * 0.3, this.mouth.pucker);
      drivingMouth = true;
    } else if (this.mouth.open > 0.004) {
      const decay = 1 - Math.exp(-16 * safeDt);
      this.mouth.open = lerp(this.mouth.open, 0, decay);
      this.mouth.funnel = lerp(this.mouth.funnel, 0, decay);
      this.mouth.pucker = lerp(this.mouth.pucker, 0, decay);
      this.speechEnergy = lerp(this.speechEnergy, 0, decay);
      working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, this.mouth.open);
      drivingMouth = true;
    }

    // 2. Organic Neuro-like semantic micro-motion (only when face tracking & explicit cute motion are idle)
    if (!options.faceTrackingActive && !options.motionActive) {
      if (this.phase === 'thinking' || this.phase === 'speaking') {
        const tSec = (now - this.phaseStartedAt) / 1000;
        const motion = sampleSemanticStateMotion(this.phase, tSec);
        if (this.phase === 'speaking' && this.speechEnergy > 0.08) {
          motion.ParamAngleY = (motion.ParamAngleY ?? 0) + this.speechEnergy * 2.8;
          motion.ParamBrowLY = (motion.ParamBrowLY ?? 0) + this.speechEnergy * 0.16;
          motion.ParamBrowRY = (motion.ParamBrowRY ?? 0) + this.speechEnergy * 0.16;
        }
        const alpha = 1 - Math.exp(-6.5 * safeDt);
        for (const [k, targetVal] of Object.entries(motion)) {
          if (typeof targetVal !== 'number' || !Number.isFinite(targetVal)) continue;
          const id = k as ParamId;
          const prev = this.lastHeadParams[id] ?? 0;
          const next = lerp(prev, targetVal, alpha);
          this.lastHeadParams[id] = next;
          working[id] = working[id] + next;
        }
      } else if (this.blendOutRemaining > 0 && this.blendOutParams) {
        this.blendOutRemaining = Math.max(0, this.blendOutRemaining - safeDt);
        const r = this.blendOutRemaining / BLEND_OUT_SEC;
        const w = r * r * (3 - 2 * r);
        for (const [k, snapVal] of Object.entries(this.blendOutParams)) {
          if (typeof snapVal !== 'number' || !Number.isFinite(snapVal)) continue;
          const id = k as ParamId;
          working[id] = working[id] + snapVal * w;
        }
        if (this.blendOutRemaining <= 0.0001) {
          this.blendOutParams = null;
          this.lastHeadParams = {};
        }
      }
    }

    return drivingMouth;
  }

  public dispose(): void {
    this.disconnect();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => undefined);
      this.audioCtx = null;
      this.analyser = null;
      this.freqDb = null;
    }
    this.listeners.clear();
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.audioCtx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      const ctx = new Ctor();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.55;
      analyser.connect(ctx.destination);
      this.audioCtx = ctx;
      this.analyser = analyser;
      this.freqDb = new Float32Array(new ArrayBuffer(analyser.frequencyBinCount * 4));
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => undefined);
    }
    return this.audioCtx;
  }

  private sendJson(payload: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    try {
      this.ws.send(JSON.stringify(payload));
    } catch {
      // ignore send race
    }
  }

  private setPhase(next: OlvPhase): void {
    if (this.phase === next) return;
    if (next === 'idle' && Object.keys(this.lastHeadParams).length > 0) {
      this.blendOutParams = { ...this.lastHeadParams };
      this.blendOutRemaining = BLEND_OUT_SEC;
    }
    this.phase = next;
    this.phaseStartedAt = performance.now();
  }

  private pushMessage(role: OlvChatMessage['role'], name: string, text: string, tags?: string[]): string {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    this.messages = [
      ...this.messages.slice(-(MAX_CHAT_MESSAGES - 1)),
      { id, role, name, text, tags, ts: Date.now() },
    ];
    return id;
  }

  private appendAiText(speaker: string, segmentText: string, tags: string[]): void {
    const clean = segmentText.trim();
    if (!clean) return;
    if (this.currentTurnAiMsgId) {
      this.messages = this.messages.map((m) =>
        m.id === this.currentTurnAiMsgId
          ? {
              ...m,
              text: `${m.text}${m.text ? ' ' : ''}${clean}`,
              tags: tags.length ? Array.from(new Set([...(m.tags ?? []), ...tags])) : m.tags,
            }
          : m
      );
    } else {
      this.currentTurnAiMsgId = this.pushMessage('ai', speaker || '南小科', clean, tags);
    }
  }

  private handleServerMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = typeof msg.type === 'string' ? msg.type : '';

    switch (type) {
      case 'set-model-and-conf': {
        if (typeof msg.conf_name === 'string' && msg.conf_name) this.confName = msg.conf_name;
        if (typeof msg.conf_uid === 'string') this.confUid = msg.conf_uid;
        this.emit();
        break;
      }

      case 'config-files': {
        const rawFiles = Array.isArray(msg.configs)
          ? msg.configs
          : Array.isArray(msg.files)
            ? msg.files
            : [];
        const parsed: OlvConfigFile[] = [];
        for (const item of rawFiles) {
          if (typeof item === 'string') {
            parsed.push({ filename: item, label: item.replace(/\.ya?ml$/i, '') });
          } else if (item && typeof item === 'object') {
            const rec = item as Record<string, unknown>;
            const filename = String(rec.filename ?? rec.file ?? '');
            const label = String(rec.name ?? filename.replace(/\.ya?ml$/i, ''));
            if (filename) parsed.push({ filename, label });
          }
        }
        this.configs = parsed;
        this.emit();
        break;
      }

      case 'control': {
        const text = typeof msg.text === 'string' ? msg.text : '';
        if (text === 'conversation-chain-start') {
          this.currentTurnAiMsgId = null;
          this.heardTextThisTurn = '';
          this.backendSynthDone = false;
          this.setPhase('thinking');
          this.emit();
        } else if (text === 'conversation-chain-end') {
          if (!this.active && this.queue.length === 0) {
            this.setPhase('idle');
          }
          this.emit();
        } else if (text === 'interrupt') {
          this.stopPlayback(true);
          this.setPhase('idle');
          this.emit();
        }
        break;
      }

      case 'user-input-transcription': {
        const text = typeof msg.text === 'string' ? msg.text.trim() : '';
        if (text) {
          this.pushMessage('user', '语音', text);
          this.emit();
        }
        break;
      }

      case 'audio': {
        const displayObj =
          msg.display_text && typeof msg.display_text === 'object'
            ? (msg.display_text as Record<string, unknown>)
            : null;
        const text = typeof displayObj?.text === 'string' ? displayObj.text : '';
        const speaker = typeof displayObj?.name === 'string' && displayObj.name ? displayObj.name : '南小科';
        const actionsObj =
          msg.actions && typeof msg.actions === 'object'
            ? (msg.actions as Record<string, unknown>)
            : null;
        const rawExprs = Array.isArray(actionsObj?.expressions) ? actionsObj.expressions : [];
        const tags = rawExprs
          .map(normalizeTagToken)
          .filter((v): v is string => Boolean(v));

        const volumes = Array.isArray(msg.volumes)
          ? msg.volumes.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
          : [];
        const sliceLengthMs =
          typeof msg.slice_length === 'number' && msg.slice_length > 0 ? msg.slice_length : 20;
        const audioBase64 = typeof msg.audio === 'string' && msg.audio.length > 0 ? msg.audio : null;

        this.queue.push({
          audioBase64,
          volumes,
          sliceLengthMs,
          text,
          speaker,
          tags,
        });
        this.pumpQueue();
        this.emit();
        break;
      }

      case 'backend-synth-complete': {
        this.backendSynthDone = true;
        if (!this.active && this.queue.length === 0) {
          this.notifyPlaybackComplete();
        }
        break;
      }

      case 'force-new-message': {
        this.currentTurnAiMsgId = null;
        break;
      }

      case 'error': {
        const err = typeof msg.message === 'string' ? msg.message : '后端返回未知错误';
        this.errorText = err;
        this.setPhase('idle');
        this.callbacks.onToast?.(`AI 后端提示：${err}`);
        this.emit();
        break;
      }

      default:
        break;
    }
  }

  private applyTags(tags: string[]): void {
    if (!tags.length) return;
    const labels: string[] = [];
    for (const tag of tags) {
      labels.push(TAG_LABELS_ZH[tag] ?? tag);
      if (tag.startsWith('expr:')) {
        const exprId = tag.slice(5);
        this.callbacks.onExpression(exprId);
        // Reset eye overlay back to normal unless an explicit eye tag overrides it
        if (exprId === 'surprised') {
          this.callbacks.onEyeMode('normal');
        }
      } else if (tag.startsWith('motion:')) {
        this.callbacks.onMotion(tag.slice(7));
      } else if (tag.startsWith('eye:')) {
        const eye = tag.slice(4) as EyeOverlayMode;
        if (eye === 'normal' || eye === 'starry' || eye === 'closed' || eye === 'xd') {
          this.callbacks.onEyeMode(eye);
        }
      } else if (tag.startsWith('coat:')) {
        this.callbacks.onCoat?.(tag.slice(5) === 'on');
      }
    }
    this.lastTags = labels;
  }

  private pumpQueue(): void {
    if (this.active) return;
    const next = this.queue.shift();
    if (!next) {
      if (this.backendSynthDone) {
        this.notifyPlaybackComplete();
      }
      if (this.phase === 'speaking') {
        this.setPhase('idle');
      }
      this.emit();
      return;
    }

    const seq = ++this.playSeq;
    this.setPhase('speaking');
    this.activeSpeaker = next.speaker;
    this.activeSubtitle = next.text;
    if (next.text) {
      this.heardTextThisTurn = `${this.heardTextThisTurn} ${next.text}`.trim();
    }

    const displayTags = next.tags.map((t) => TAG_LABELS_ZH[t] ?? t);
    this.applyTags(next.tags);
    this.appendAiText(next.speaker, next.text, displayTags);

    this.sendJson({
      type: 'audio-play-start',
      display_text: { text: next.text, name: next.speaker },
    });

    const placeholder: ActivePlayback = {
      item: next,
      startedAtPerf: performance.now(),
      audioStartCtxTime: 0,
      durationMs: Math.max(800, next.text.length * 140),
      source: null,
      analysis: null,
      timeline: null,
      silentTimer: null,
    };
    this.active = placeholder;
    this.emit();

    if (next.text) {
      void buildVisemeTimeline(next.text, 1.0).then((tl) => {
        if (this.playSeq === seq && this.active === placeholder && !placeholder.timeline) {
          placeholder.timeline = tl;
        }
      });
    }

    const finishItem = () => {
      if (this.playSeq !== seq || this.active !== placeholder) return;
      if (placeholder.silentTimer !== null) {
        window.clearTimeout(placeholder.silentTimer);
        placeholder.silentTimer = null;
      }
      this.active = null;
      this.pumpQueue();
    };

    if (!next.audioBase64) {
      placeholder.silentTimer = window.setTimeout(finishItem, Math.min(4500, placeholder.durationMs));
      return;
    }

    const ctx = this.ensureAudioContext();
    if (!ctx || !this.analyser) {
      placeholder.silentTimer = window.setTimeout(finishItem, Math.min(4500, placeholder.durationMs));
      return;
    }

    void (async () => {
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => undefined);
        }
        const arrayBuf = base64ToArrayBuffer(next.audioBase64!);
        const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
        if (this.playSeq !== seq || this.active !== placeholder) return;

        const analysis = analyzeAudioBuffer(decoded, 10);
        const baseTimeline = next.text ? await buildVisemeTimeline(next.text, 1.0) : null;
        if (this.playSeq !== seq || this.active !== placeholder) return;
        const alignedTimeline = baseTimeline ? alignTimelineToAudio(baseTimeline, analysis) : null;

        const src = ctx.createBufferSource();
        src.buffer = decoded;
        src.connect(this.analyser!);

        placeholder.source = src;
        placeholder.analysis = analysis;
        placeholder.timeline = alignedTimeline;
        placeholder.durationMs = decoded.duration * 1000;
        placeholder.audioStartCtxTime = ctx.currentTime;
        placeholder.startedAtPerf = performance.now();

        src.onended = () => finishItem();
        src.start(0);
      } catch {
        // Fallback to silent text/volume playback if audio fails to decode
        if (this.playSeq !== seq || this.active !== placeholder) return;
        const estMs = next.volumes.length
          ? next.volumes.length * next.sliceLengthMs
          : Math.max(900, next.text.length * 145);
        placeholder.silentTimer = window.setTimeout(finishItem, estMs);
      }
    })();
  }

  private notifyPlaybackComplete(): void {
    this.backendSynthDone = false;
    this.sendJson({ type: 'frontend-playback-complete' });
    this.setPhase('idle');
    this.emit();
  }

  private stopPlayback(blendOut: boolean): void {
    this.playSeq += 1;
    this.queue.length = 0;
    if (this.active) {
      if (this.active.silentTimer !== null) {
        window.clearTimeout(this.active.silentTimer);
      }
      if (this.active.source) {
        try {
          this.active.source.onended = null;
          this.active.source.stop();
          this.active.source.disconnect();
        } catch {
          // ignore
        }
      }
      this.active = null;
    }
    if (blendOut && Object.keys(this.lastHeadParams).length > 0) {
      this.blendOutParams = { ...this.lastHeadParams };
      this.blendOutRemaining = BLEND_OUT_SEC;
    }
  }

  private buildSnapshot(): OlvSnapshot {
    return {
      wsUrl: this.wsUrl,
      connState: this.connState,
      phase: this.phase,
      confName: this.confName,
      confUid: this.confUid,
      configs: this.configs,
      activeSubtitle: this.activeSubtitle,
      activeSpeaker: this.activeSpeaker,
      lastTags: this.lastTags,
      messages: this.messages,
      micRecording: this.micRecording,
      errorText: this.errorText,
      queueLength: this.queue.length,
    };
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) {
      listener();
    }
  }
}
