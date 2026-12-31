import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './desk.css';
import { BrandMark, DeskIcon } from './icons';
import { DESK_BG_NAMES, renderDeskBackdrop, type DeskBgId } from './backdrop';
import { finishWebM, type WebMStats } from './webm';
import {
  DEFAULT_FACE_TRACKING_CONFIG,
  EXPRESSION_PRESETS,
  NEUTRAL_TRACKED_STAGE_TRANSFORM,
  PARAM_DEFINITIONS,
  VOWEL_PRESETS,
  applyTrackedStageTransform,
  createDefaultParams,
  mergeTrackingConfig,
  type EyeOverlayMode,
  type FaceTrackingConfig,
  type ParamId,
  type ParamValues,
  type PhysicsConfig,
  type RigManifest,
  type TrackedStageTransform,
  type TrackingMode,
  type VowelPreset,
} from '../types/live2d';
import { DEFAULT_CHARACTER_ID, findCharacterPack, getCharacterPack } from '../characters/registry';
import { parseRigManifest } from '../characters/parseRig';
import { countWornOutfitAccessories, resolveOutfitAccessoryIds } from '../characters/outfitAccessories';
import { Live2DWebGLRenderer } from '../engine/webglRenderer';
import { Live2DPhysicsEngine } from '../engine/physics';
import { AudioLipSyncAnalyzer, WebcamFaceTracker } from '../engine/faceTracker';
import {
  CUTE_MOTION_PRESETS,
  blendCuteMotionInto,
  blendExpressionOverTracking,
  type CuteMotionPreset,
} from '../engine/cuteMotions';
import { OlvBridgeEngine, type OlvSnapshot } from '../engine/olvBridge';
import {
  ObsBridgeSocket,
  createBackgroundTicker,
  createObsKeepAliveLock,
  probeObsBridge,
  type BackgroundTicker,
  type ObsKeepAliveLock,
} from '../bridge/obsBridgeClient';
import {
  OBS_FRAME_HEARTBEAT_MS,
  UNAVAILABLE_OBS_STATUS,
  buildObsTransparentUrl,
  encodeParamValues,
  paramsArrayChanged,
  quantizeStageTransform,
  stageTransformChanged,
  type ObsBridgeMessage,
  type ObsBridgeStatus,
  type ObsPartStateMap,
} from '../types/obsBridge';

type AspectId = 'v' | 'h' | 's';
type PoseId = 'full' | 'half' | 'near';
type RecordFormatId = 'alpha' | 'alpha2k' | 'lite' | 'preview' | 'blue' | 'pink' | 'green';
type TuneTabId = 'params' | 'layers' | 'physics' | 'voice';
type ParamSubTab = 'pose' | 'eyes' | 'mouth';
type ModalKind = null | 'help' | 'about' | 'keys' | 'copyFallback';

const ASPECT_SIZES: Record<AspectId, [number, number]> = {
  v: [1080, 1440],
  h: [1920, 1080],
  s: [1080, 1080],
};

const ASPECT_SIZES_2K: Record<AspectId, [number, number]> = {
  v: [1440, 1920],
  h: [2560, 1440],
  s: [1440, 1440],
};

function resolveRecordSize(ratio: AspectId, fmt: RecordFormatId): [number, number] {
  if (fmt === 'alpha2k') return ASPECT_SIZES_2K[ratio];
  const [bw, bh] = ASPECT_SIZES[ratio];
  if (fmt === 'lite') {
    return [Math.round((bw * 2) / 3) & ~1, Math.round((bh * 2) / 3) & ~1];
  }
  return [bw, bh];
}

const POSE_VIEWS: Record<PoseId, { zoom: number; panX: number; panY: number; step: number }> = {
  full: { zoom: 0.98, panX: 0, panY: 0.0, step: 0 },
  half: { zoom: 1.85, panX: 0, panY: -0.50, step: 11 },
  near: { zoom: 2.95, panX: 0, panY: -1.16, step: 19 },
};

const DEFAULT_PHYSICS: PhysicsConfig = {
  enabled: true,
  hairStiffness: 1.3,
  hairDamping: 0.95,
  eyeJellyIntensity: 0.95,
  clothIntensity: 0.25,
  earBounce: 1.1,
  bustIntensity: 0.45,
  bustSoftness: 1.0,
  breathEnabled: true,
  breathSpeed: 1.0,
  breathAmp: 1.0,
  autoBlink: true,
  blinkInterval: 3.4,
  ledPulse: true,
};

const LIGHT_PHYSICS: Partial<PhysicsConfig> = {
  clothIntensity: 0.2,
  hairStiffness: 1.35,
  hairDamping: 1.05,
  bustIntensity: 0.3,
};

const EXPR_SHORT_LABELS: Record<string, string> = {
  default: '默认',
  happy: '开心',
  crescent: '月牙笑',
  xd: '> <',
  surprised: '星星眼',
  shy: '害羞',
  frown: '撇嘴',
  angry: '生气',
};

const EYE_MODES: ReadonlyArray<{ id: EyeOverlayMode; label: string }> = [
  { id: 'normal', label: '正常' },
  { id: 'starry', label: '星星眼' },
  { id: 'closed', label: '闭眼' },
  { id: 'xd', label: '> <' },
];

const POSE_PARAMS: readonly ParamId[] = [
  'ParamAngleX',
  'ParamAngleY',
  'ParamAngleZ',
  'ParamBodyAngleX',
  'ParamBodyAngleY',
  'ParamBodyAngleZ',
  'ParamArmL',
  'ParamArmR',
];
const EYE_PARAMS: readonly ParamId[] = [
  'ParamEyeLOpen',
  'ParamEyeROpen',
  'ParamEyeLSmile',
  'ParamEyeRSmile',
  'ParamEyeBallX',
  'ParamEyeBallY',
  'ParamEyeStarry',
  'ParamEyeXD',
  'ParamBrowLY',
  'ParamBrowRY',
  'ParamBrowLAngle',
  'ParamBrowRAngle',
];
const MOUTH_PARAMS: readonly ParamId[] = [
  'ParamMouthOpenY',
  'ParamMouthForm',
  'ParamMouthFunnel',
  'ParamMouthPucker',
  'ParamMouthX',
  'ParamCheekPuff',
  'ParamCheek',
];

const PREF_KEY = 'xiaoke.desk27.prefs';

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function stepToZoom(step: number): number {
  return clamp(0.98 * Math.pow(1.0595, step), 0.65, 4.5);
}

function zoomToStep(zoom: number): number {
  return Math.round(Math.log(Math.max(0.65, zoom) / 0.98) / Math.log(1.0595));
}

function formatStamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

interface PhoneRawPacket {
  faceFound?: boolean;
  error?: string;
  rotation?: { x: number; y: number; z: number };
  position?: { x: number; y: number; z: number };
  blendShapes?: Record<string, number>;
}

export const DeskStudio: React.FC = () => {
  const pack = useMemo(
    () => findCharacterPack('scholar') ?? getCharacterPack(DEFAULT_CHARACTER_ID),
    []
  );
  const isV3 = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const sp = new URLSearchParams(window.location.search);
    return window.location.port === '18130' || sp.get('ai') === '1' || sp.get('v') === '3';
  }, []);

  // Core manifest & ready state
  const [manifest, setManifest] = useState<RigManifest | null>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Tracking & input states
  const [mode, setMode] = useState<TrackingMode>('manual');
  const [trackingConfig, setTrackingConfig] = useState<FaceTrackingConfig>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return mergeTrackingConfig({ ...DEFAULT_FACE_TRACKING_CONFIG, mode: 'manual' }, saved.tracking);
    } catch {
      return { ...DEFAULT_FACE_TRACKING_CONFIG, mode: 'manual' };
    }
  });
  const [camActive, setCamActive] = useState(false);
  const [camStarting, setCamStarting] = useState(false);
  const [faceDetected, setFaceDetected] = useState(false);
  const [micActive, setMicActive] = useState(false);
  const [micStarting, setMicStarting] = useState(false);
  const [showSense, setShowSense] = useState(false);
  const [deviceWarn, setDeviceWarn] = useState('');

  // iPhone VTS UDP bridge (via NxObs27 /ws/iphone)
  const [phonePanelOpen, setPhonePanelOpen] = useState(false);
  const [phoneIp, setPhoneIp] = useState('');
  const [phonePort, setPhonePort] = useState('21412');
  const [phoneState, setPhoneState] = useState<'off' | 'wait' | 'face' | 'empty'>('off');

  // Composition & stage
  const [ratio, setRatio] = useState<AspectId>('v');
  const [pose, setPose] = useState<PoseId | null>('half');
  const [view, setView] = useState(() => ({ ...POSE_VIEWS.half }));
  const [bg, setBg] = useState<DeskBgId>('mint');
  const [focusMode, setFocusMode] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [screenPx, setScreenPx] = useState<{ w: number; h: number }>({ w: 480, h: 640 });

  // Performance: ai / acts / looks / mouths
  const [perfTab, setPerfTab] = useState<'ai' | 'acts' | 'looks'>(() => (isV3 ? 'ai' : 'acts'));
  const [activeExprId, setActiveExprId] = useState('default');
  const [activeVowelId, setActiveVowelId] = useState<VowelPreset['id'] | null>('REST');
  const [activeMotionId, setActiveMotionId] = useState<string | null>(null);
  const [motionProgress, setMotionProgress] = useState(0);

  // Open-LLM-VTuber (3.0 AI Brain) state
  const olvRef = useRef<OlvBridgeEngine | null>(null);
  const [olvSnap, setOlvSnap] = useState<OlvSnapshot>(() => ({
    wsUrl: 'ws://127.0.0.1:12393/client-ws',
    connState: 'disconnected',
    phase: 'idle',
    confName: '南小科·元气主播',
    confUid: '',
    configs: [],
    activeSubtitle: '',
    activeSpeaker: '南小科',
    lastTags: [],
    messages: [],
    micRecording: false,
    errorText: '',
    queueLength: 0,
  }));
  const [olvInput, setOlvInput] = useState('');
  const [olvUrlOpen, setOlvUrlOpen] = useState(false);
  const [olvUrlDraft, setOlvUrlDraft] = useState('ws://127.0.0.1:12393/client-ws');
  const [showSubtitle, setShowSubtitle] = useState(true);
  const olvFeedRef = useRef<HTMLDivElement | null>(null);
  const olvActionsRef = useRef<{
    selectExpression: (id: string) => void;
    triggerMotion: (id: string) => void;
    updateTracking: (patch: Partial<FaceTrackingConfig>) => void;
    setCoat: (worn: boolean) => void;
    showToast: (msg: string, ms?: number) => void;
  }>({
    selectExpression: () => undefined,
    triggerMotion: () => undefined,
    updateTracking: () => undefined,
    setCoat: () => undefined,
    showToast: () => undefined,
  });

  // Model tuning inspector
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [tuneTab, setTuneTab] = useState<TuneTabId>('physics');
  const [paramSubTab, setParamSubTab] = useState<ParamSubTab>('pose');
  const [physicsConfig, setPhysicsConfig] = useState<PhysicsConfig>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(PREF_KEY) || '{}');
      return { ...DEFAULT_PHYSICS, ...(saved.physics || {}) };
    } catch {
      return { ...DEFAULT_PHYSICS };
    }
  });
  const [paramOffsets, setParamOffsets] = useState<Partial<Record<ParamId, number>>>({});
  const [partStates, setPartStates] = useState<ObsPartStateMap>({});
  const [layerSearch, setLayerSearch] = useState('');

  // Local Web Speech TTS & mic meter
  const [liveJaw, setLiveJaw] = useState(0);
  const [ttsText, setTtsText] = useState('');
  const [ttsRate, setTtsRate] = useState(1.0);
  const [ttsVoices, setTtsVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [ttsVoiceIdx, setTtsVoiceIdx] = useState(0);
  const [ttsSpeaking, setTtsSpeaking] = useState(false);

  // Recording & export (default recordAudio ON in 3.0 AI Studio so AI voice is always captured)
  const [recordFormat, setRecordFormat] = useState<RecordFormatId>('alpha');
  const [recordAudio, setRecordAudio] = useState(() => isV3);
  const [recording, setRecording] = useState(false);
  const [recSec, setRecSec] = useState(0);
  const [lastClip, setLastClip] = useState<{ url: string; name: string } | null>(null);

  // OBS bridge & UI chrome
  const [obsStatus, setObsStatus] = useState<ObsBridgeStatus>(UNAVAILABLE_OBS_STATUS);
  const [modal, setModal] = useState<ModalKind>(null);
  const [toastMsg, setToastMsg] = useState('');

  // Mutable refs for 60 FPS loop
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const backdropHostRef = useRef<HTMLDivElement | null>(null);
  const glCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null);

  const rendererRef = useRef<Live2DWebGLRenderer | null>(null);
  const physicsEngineRef = useRef<Live2DPhysicsEngine | null>(null);
  const webcamRef = useRef<WebcamFaceTracker | null>(null);
  const audioRef = useRef<AudioLipSyncAnalyzer | null>(null);
  const obsSocketRef = useRef<ObsBridgeSocket | null>(null);
  const phoneWsRef = useRef<WebSocket | null>(null);

  const modeRef = useRef(mode);
  modeRef.current = mode;
  const trackingConfigRef = useRef(trackingConfig);
  trackingConfigRef.current = trackingConfig;
  const physicsConfigRef = useRef(physicsConfig);
  physicsConfigRef.current = physicsConfig;
  const viewRef = useRef(view);
  viewRef.current = view;
  const ratioRef = useRef<AspectId>(ratio);
  ratioRef.current = ratio;
  const wireframeRef = useRef(wireframe);
  wireframeRef.current = wireframe;
  const activeExprIdRef = useRef(activeExprId);
  activeExprIdRef.current = activeExprId;
  const paramOffsetsRef = useRef(paramOffsets);
  paramOffsetsRef.current = paramOffsets;
  const partStatesRef = useRef(partStates);
  partStatesRef.current = partStates;
  const micActiveRef = useRef(micActive);
  micActiveRef.current = micActive;
  const camActiveRef = useRef(camActive);
  camActiveRef.current = camActive;
  const obsCountRef = useRef(0);
  const obsPrimaryRef = useRef(true);
  const obsSyncBackgroundTickerRef = useRef<(() => void) | null>(null);

  const manualParamsRef = useRef<ParamValues>(createDefaultParams());
  const targetExprRef = useRef<Partial<ParamValues> | null>(null);
  const workingParamsRef = useRef<ParamValues>(createDefaultParams());
  const cursorTargetRef = useRef({ x: 0, y: 0 });
  const cursorSmoothRef = useRef({ x: 0, y: 0 });
  const trackedStageRef = useRef<TrackedStageTransform>({ ...NEUTRAL_TRACKED_STAGE_TRANSFORM });
  const activeMotionRef = useRef<{ preset: CuteMotionPreset; elapsed: number } | null>(null);
  const ttsMouthRef = useRef({ active: false, rate: 1, beat: 0, phase: 0 });
  const phoneFrameRef = useRef<{
    active: boolean;
    faceFound: boolean;
    cal: { x: number; y: number; z: number; px: number; py: number; pz: number; ready: boolean };
    raw: { x: number; y: number; z: number; px: number; py: number; pz: number };
    params: Partial<ParamValues>;
    stage: TrackedStageTransform;
  }>({
    active: false,
    faceFound: false,
    cal: { x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0, ready: false },
    raw: { x: 0, y: 0, z: 0, px: 0, py: 0, pz: 0 },
    params: {},
    stage: { ...NEUTRAL_TRACKED_STAGE_TRANSFORM },
  });

  // Sync-in-RAF hooks for zero-blank PNG & Video capture
  const pendingSnapRef = useRef(false);
  const lastFinalParamsRef = useRef<ParamValues>(createDefaultParams());
  const activeRecRef = useRef<{
    draw: () => void;
    w: number;
    h: number;
    rec: MediaRecorder;
    stream: MediaStream;
    voiceStream: MediaStream | null;
    releaseAudio: (() => void) | null;
    chunks: Blob[];
    transparent: boolean;
    lastDraw: number;
    startMs: number;
    clock: number;
    ending: boolean;
  } | null>(null);

  const obsLastFinalRef = useRef<number[] | null>(null);
  const obsLastStageRef = useRef<TrackedStageTransform | undefined>(undefined);
  const obsLastSentMsRef = useRef(0);
  const obsEncodeBufRef = useRef<number[]>([]);
  const dragRef = useRef<{ active: boolean; x: number; y: number; panX: number; panY: number }>({
    active: false,
    x: 0,
    y: 0,
    panX: 0,
    panY: 0,
  });
  const toastTimerRef = useRef<number | undefined>(undefined);
  const utterRef = useRef<SpeechSynthesisUtterance | null>(null);
  const heldKeyRef = useRef<{ code: string; prevExpr: string } | null>(null);

  const dims = ASPECT_SIZES[ratio];
  const obsUrl = useMemo(() => {
    if (typeof window === 'undefined') return 'http://127.0.0.1:18127/?obs=1&char=scholar';
    return buildObsTransparentUrl({
      origin: window.location.origin,
      pathname: '/',
      characterId: 'scholar',
    });
  }, []);

  const outfitAccessoryIds = useMemo(
    () => (manifest ? resolveOutfitAccessoryIds(manifest, []) : []),
    [manifest]
  );
  const coatWorn = useMemo(
    () => countWornOutfitAccessories(outfitAccessoryIds, partStates) > 0,
    [outfitAccessoryIds, partStates]
  );

  const showToast = useCallback((msg: string, ms = 3200) => {
    window.clearTimeout(toastTimerRef.current);
    setToastMsg(msg);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), ms);
  }, []);

  // Persist user preferences cleanly
  useEffect(() => {
    try {
      localStorage.setItem(
        PREF_KEY,
        JSON.stringify({
          physics: physicsConfig,
          tracking: {
            smoothing: trackingConfig.smoothing,
            headSensitivity: trackingConfig.headSensitivity,
            mouthSensitivity: trackingConfig.mouthSensitivity,
            eyeSensitivity: trackingConfig.eyeSensitivity,
            positionTracking: trackingConfig.positionTracking,
            positionSensitivity: trackingConfig.positionSensitivity,
            zoomSensitivity: trackingConfig.zoomSensitivity,
            mirror: trackingConfig.mirror,
            armRestAngle: trackingConfig.armRestAngle ?? 0,
          },
        })
      );
    } catch {
      // ignore storage errors
    }
  }, [physicsConfig, trackingConfig]);

  // Fit stage screen to center surface with exact aspect ratio
  useEffect(() => {
    const el = surfaceRef.current;
    if (!el) return;
    const recalc = () => {
      const [w, h] = ASPECT_SIZES[ratio];
      const pad = el.clientWidth < 460 ? 18 : 32;
      const scale = Math.max(0.05, Math.min((el.clientWidth - pad) / w, (el.clientHeight - pad) / h));
      setScreenPx({ w: Math.round(w * scale), h: Math.round(h * scale) });
    };
    recalc();
    const ro = new ResizeObserver(recalc);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ratio, focusMode, inspectorOpen]);

  // Repaint preview backdrop canvas
  useEffect(() => {
    const host = backdropHostRef.current;
    if (!host) return;
    if (bg === 'check') {
      host.replaceChildren();
      return;
    }
    const [w, h] = ASPECT_SIZES[ratio];
    const canvas = renderDeskBackdrop(bg, w, h);
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    host.replaceChildren(canvas);
  }, [bg, ratio]);

  // Push discrete OBS snapshot helper
  const pushObsSnapshot = useCallback(() => {
    const sock = obsSocketRef.current;
    if (!sock || !sock.isOpen() || !obsPrimaryRef.current) return;
    sock.sendState({
      characterId: pack.id,
      activeExpressionId: activeExprIdRef.current,
      partStates: partStatesRef.current,
      physicsConfig: physicsConfigRef.current,
      trackingConfig: trackingConfigRef.current,
      stageCast: { main: { linked: true, mirror: false, offsetX: 0, offsetY: 0, scale: 1 }, guests: [] },
      wornAccessories: [],
      view: {
        zoom: viewRef.current.zoom,
        panX: viewRef.current.panX,
        panY: viewRef.current.panY,
      },
      updatedAt: Date.now(),
    });
  }, [pack.id]);

  useEffect(() => {
    if (!ready) return;
    pushObsSnapshot();
  }, [ready, activeExprId, partStates, physicsConfig, trackingConfig, view, pushObsSnapshot]);

  // Connect OBS WebSocket bridge
  useEffect(() => {
    let cancelled = false;
    let sock: ObsBridgeSocket | null = null;
    const init = async () => {
      const status = (await probeObsBridge()) ?? UNAVAILABLE_OBS_STATUS;
      if (cancelled) return;
      obsCountRef.current = status.obsCount;
      setObsStatus(status);
      obsSyncBackgroundTickerRef.current?.();
      if (!status.available) return;
      sock = new ObsBridgeSocket(
        'studio',
        (msg: ObsBridgeMessage) => {
          if (cancelled || msg.type !== 'obs:status') return;
          obsCountRef.current = msg.status.obsCount;
          obsPrimaryRef.current = msg.status.isPrimary !== false;
          setObsStatus(msg.status);
          if (obsPrimaryRef.current && msg.status.obsCount > 0) {
            obsLastFinalRef.current = null;
            obsLastStageRef.current = undefined;
            pushObsSnapshot();
          }
          obsSyncBackgroundTickerRef.current?.();
        },
        (connected) => {
          if (cancelled) return;
          if (connected) {
            obsLastFinalRef.current = null;
            pushObsSnapshot();
          } else {
            obsCountRef.current = 0;
            obsPrimaryRef.current = false;
            setObsStatus((prev) => ({ ...prev, obsCount: 0, isPrimary: false }));
          }
          obsSyncBackgroundTickerRef.current?.();
        }
      );
      obsSocketRef.current = sock;
    };
    void init();
    return () => {
      cancelled = true;
      sock?.dispose();
      obsSocketRef.current = null;
      obsCountRef.current = 0;
      obsPrimaryRef.current = false;
      obsSyncBackgroundTickerRef.current?.();
    };
  }, [pushObsSnapshot]);

  // Sync partStates to WebGL renderer
  useEffect(() => {
    rendererRef.current?.updatePartState(partStates);
  }, [partStates]);

  // Boot WebGL2 Renderer + Load Xiaoke 2.7 57-layer Rig + Main 60 FPS Loop
  useEffect(() => {
    const canvas = glCanvasRef.current;
    if (!canvas) return;
    let disposed = false;
    let rafId = 0;
    let bgTicker: BackgroundTicker | null = null;
    let keepAliveLock: ObsKeepAliveLock | null = null;
    let watchdogTimer: number | null = null;
    let syncBackgroundTicker: (() => void) | null = null;

    const physics = new Live2DPhysicsEngine();
    physicsEngineRef.current = physics;
    const webcam = new WebcamFaceTracker();
    webcamRef.current = webcam;
    const audio = new AudioLipSyncAnalyzer();
    audioRef.current = audio;

    let renderer: Live2DWebGLRenderer;
    try {
      renderer = new Live2DWebGLRenderer(canvas);
      rendererRef.current = renderer;
    } catch {
      setLoadError('无法创建 WebGL 2 画面，请使用开启硬件加速的 Chrome 或 Edge。');
      return;
    }

    const load = async () => {
      try {
        const res = await fetch(pack.rigUrl, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const raw = await res.json();
        const parsed = parseRigManifest(raw, pack.id);
        if (disposed) return;

        await renderer.loadRig(parsed, pack.render);
        if (disposed) return;

        const initParts: ObsPartStateMap = {};
        for (const pt of parsed.parts) {
          initParts[pt.id] = { visible: pt.visible, opacity: pt.opacity };
        }
        partStatesRef.current = initParts;
        setPartStates(initParts);
        setManifest(parsed);
        setReady(true);

        let prevTime = performance.now();
        let lastRafEndMs = prevTime;
        let rafStalled = false;
        let jawTick = 0;
        let motionTick = 0;

        const stepFrame = (now: number, isBackgroundTick: boolean) => {
          if (disposed) return;
          if (isBackgroundTick && now - prevTime < 6) return;
          const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
          prevTime = Math.max(prevTime, now);

          // Smooth manual expression transitions
          if (targetExprRef.current) {
            const ease = 1 - Math.exp(-12 * dt);
            let done = true;
            for (const [k, goal] of Object.entries(targetExprRef.current)) {
              if (typeof goal !== 'number') continue;
              const key = k as ParamId;
              const cur = manualParamsRef.current[key];
              const next = cur + (goal - cur) * ease;
              if (Math.abs(goal - next) > 0.002) {
                manualParamsRef.current[key] = next;
                done = false;
              } else {
                manualParamsRef.current[key] = goal;
              }
            }
            if (done) targetExprRef.current = null;
          }

          const working = workingParamsRef.current;
          Object.assign(working, manualParamsRef.current);
          let allowAutoBlink = true;
          let targetStage: TrackedStageTransform | null = null;
          const curMode = modeRef.current;
          const cfg = trackingConfigRef.current;

          if (curMode === 'cursor' && !camActiveRef.current && !phoneFrameRef.current.active) {
            const cAlpha = 1 - Math.exp(-8.5 * dt);
            cursorSmoothRef.current.x = lerp(cursorSmoothRef.current.x, cursorTargetRef.current.x, cAlpha);
            cursorSmoothRef.current.y = lerp(cursorSmoothRef.current.y, cursorTargetRef.current.y, cAlpha);
            const cx = cursorSmoothRef.current.x;
            const cy = cursorSmoothRef.current.y;
            working.ParamAngleX = cx * 24;
            working.ParamAngleY = cy * 18;
            working.ParamAngleZ = cx * -7.5;
            working.ParamBodyAngleX = cx * 12;
            working.ParamBodyAngleY = cy * 7.5;
            working.ParamBodyAngleZ = cx * -6.5;
            working.ParamEyeBallX = cx * 0.88;
            working.ParamEyeBallY = cy * 0.75;
            working.ParamArmL = -cx * 0.08 + cy * 0.08;
            working.ParamArmR = cx * 0.08 + cy * 0.08;
          } else if (curMode === 'demo' && !camActiveRef.current && !phoneFrameRef.current.active) {
            const tSec = now / 1000;
            working.ParamAngleX = Math.sin(tSec * 0.92) * 16 + Math.sin(tSec * 0.37) * 4;
            working.ParamAngleY = Math.sin(tSec * 1.2) * 8;
            working.ParamAngleZ = Math.cos(tSec * 0.78) * 7.5;
            working.ParamBodyAngleX = Math.sin(tSec * 0.92 - 0.35) * 7.5;
            working.ParamBodyAngleY = Math.sin(tSec * 1.2 - 0.4) * 3.5;
            working.ParamBodyAngleZ = Math.cos(tSec * 0.78 - 0.32) * 5.2;
            working.ParamEyeBallX = Math.sin(tSec * 1.35) * 0.7;
            working.ParamEyeBallY = Math.sin(tSec * 0.85) * 0.32;
            const talkGate = Math.max(0, Math.sin(tSec * 0.85));
            const syllable = Math.max(0, Math.sin(tSec * 5.2) * 0.5 + 0.5) * talkGate;
            working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, syllable * 0.68);
            working.ParamMouthForm = lerp(working.ParamMouthForm, 0.35 + Math.sin(tSec * 1.7) * 0.45, talkGate * 0.6);
          }

          // Live webcam face tracking
          let faceDrivingMouth = false;
          if (camActiveRef.current && webcam.isRunning()) {
            const { params: tracked, telemetry, stageTransform } = webcam.step(
              cfg,
              isBackgroundTick ? { backgroundMode: true } : undefined
            );
            if (tracked && telemetry.faceDetected) {
              allowAutoBlink = false;
              faceDrivingMouth = true;
              Object.assign(working, tracked);
              if (activeExprIdRef.current !== 'default') {
                const expr = EXPRESSION_PRESETS.find((e) => e.id === activeExprIdRef.current);
                if (expr) blendExpressionOverTracking(working, expr.params);
              }
              targetStage = stageTransform;
              if (!isBackgroundTick) {
                setFaceDetected((prev) => (prev ? prev : true));
              }
            } else if (!isBackgroundTick) {
              setFaceDetected((prev) => (prev ? false : prev));
            }
          } else if (phoneFrameRef.current.active && phoneFrameRef.current.faceFound) {
            allowAutoBlink = false;
            faceDrivingMouth = true;
            Object.assign(working, phoneFrameRef.current.params);
            if (activeExprIdRef.current !== 'default') {
              const expr = EXPRESSION_PRESETS.find((e) => e.id === activeExprIdRef.current);
              if (expr) blendExpressionOverTracking(working, expr.params);
            }
            targetStage = phoneFrameRef.current.stage;
          }

          // Smooth spatial tracking transform
          const stageGoal =
            targetStage && cfg.positionTracking ? targetStage : NEUTRAL_TRACKED_STAGE_TRANSFORM;
          const sAlpha = 1 - Math.exp(-(targetStage ? 18 : 5.5) * dt);
          trackedStageRef.current.panX = lerp(trackedStageRef.current.panX, stageGoal.panX, sAlpha);
          trackedStageRef.current.panY = lerp(trackedStageRef.current.panY, stageGoal.panY, sAlpha);
          trackedStageRef.current.scale = lerp(trackedStageRef.current.scale, stageGoal.scale, sAlpha);

          // Mic audio lip sync (soft, critically-damped S-curve envelope + gentle vowel warmth)
          if (micActiveRef.current) {
            const lip = audio.sample(dt, {
              sensitivity: cfg.mouthSensitivity,
              smoothing: cfg.smoothing,
            });
            if (lip.open > 0.002) {
              working.ParamMouthOpenY = Math.max(working.ParamMouthOpenY, lip.open);
              if (!faceDrivingMouth) {
                working.ParamMouthFunnel = Math.max(working.ParamMouthFunnel, lip.funnel);
                working.ParamMouthForm = clamp(working.ParamMouthForm + lip.formOffset, -1, 1);
              }
            }
          }

          // Local Web Speech rhythmic lip sync
          if (ttsMouthRef.current.active) {
            ttsMouthRef.current.phase += dt * 11 * ttsMouthRef.current.rate;
            ttsMouthRef.current.beat = Math.max(0, ttsMouthRef.current.beat - dt * 3.2);
            const wave = (Math.sin(ttsMouthRef.current.phase) * 0.5 + 0.5) * (0.35 + 0.65 * ttsMouthRef.current.beat);
            working.ParamMouthOpenY = clamp(0.18 + wave * 0.68, 0, 0.92);
            working.ParamMouthForm = 0.25 + Math.sin(ttsMouthRef.current.phase * 0.5) * 0.35;
          }

          // Open-LLM-VTuber 3.0 AI speech lip sync + organic micro-motion
          const olvDrivingMouth = olvRef.current
            ? olvRef.current.sample(working, dt, {
                faceTrackingActive: faceDrivingMouth,
                motionActive: Boolean(activeMotionRef.current),
              })
            : false;

          // Active 2.7 Cute Motion
          const cm = activeMotionRef.current;
          if (cm) {
            cm.elapsed += dt;
            const liveTalking =
              camActiveRef.current ||
              phoneFrameRef.current.active ||
              micActiveRef.current ||
              ttsMouthRef.current.active ||
              olvDrivingMouth;
            const alive = blendCuteMotionInto(working, cm.preset, cm.elapsed, liveTalking);
            allowAutoBlink = false;
            motionTick += dt;
            if (!isBackgroundTick && motionTick >= 0.05) {
              motionTick = 0;
              setMotionProgress(clamp((cm.elapsed / cm.preset.durationSec) * 100, 0, 100));
            }
            if (!alive) {
              activeMotionRef.current = null;
              setActiveMotionId(null);
              setMotionProgress(0);
            }
          }

          // Additive manual parameter offsets from Inspector
          for (const [k, delta] of Object.entries(paramOffsetsRef.current)) {
            if (typeof delta !== 'number' || Math.abs(delta) < 1e-4) continue;
            const key = k as ParamId;
            if (
              key === 'ParamMouthOpenY' &&
              (camActiveRef.current ||
                phoneFrameRef.current.active ||
                micActiveRef.current ||
                ttsMouthRef.current.active ||
                olvDrivingMouth)
            ) {
              continue;
            }
            const def = PARAM_DEFINITIONS.find((d) => d.id === key);
            if (def) working[key] = clamp(working[key] + delta, def.min, def.max);
          }

          // Live Eye Mode Switcher (works anytime during face tracking!)
          const eyeMode = cfg.eyeOverlayMode ?? 'normal';
          if (eyeMode === 'starry') {
            working.ParamEyeStarry = 1.0;
            working.ParamEyeXD = 0;
          } else if (eyeMode === 'closed') {
            working.ParamEyeLOpen = 0;
            working.ParamEyeROpen = 0;
            working.ParamEyeLSmile = Math.min(working.ParamEyeLSmile, 0.35);
            working.ParamEyeRSmile = Math.min(working.ParamEyeRSmile, 0.35);
            working.ParamEyeXD = 0;
            allowAutoBlink = false;
          } else if (eyeMode === 'xd') {
            working.ParamEyeLOpen = 0;
            working.ParamEyeROpen = 0;
            working.ParamEyeXD = 1.0;
            allowAutoBlink = false;
          }

          // Resting arm angle slider (-28° tucked behind back .. +32° spread open)
          const armDeg = cfg.armRestAngle ?? 0;
          if (Math.abs(armDeg) > 0.01) {
            const armParam = armDeg / 25.2;
            working.ParamArmL = clamp(working.ParamArmL + armParam, -1.2, 2.2);
            working.ParamArmR = clamp(working.ParamArmR + armParam, -1.2, 2.2);
          }

          // Step Physics3
          const finalParams = physics.update(dt, working, physicsConfigRef.current, allowAutoBlink);

          // Stream live frame to connected OBS Browser Source(s) BEFORE WebGL render
          // so hidden / minimized / occluded background ticks stream without GPU swapchain stalls
          const sock = obsSocketRef.current;
          if (sock && sock.isOpen() && obsPrimaryRef.current && obsCountRef.current > 0) {
            const encoded = encodeParamValues(finalParams, obsEncodeBufRef.current);
            const qStage = quantizeStageTransform(trackedStageRef.current);
            const changed =
              paramsArrayChanged(obsLastFinalRef.current, encoded) ||
              stageTransformChanged(obsLastStageRef.current, qStage);
            if (changed || now - obsLastSentMsRef.current >= OBS_FRAME_HEARTBEAT_MS) {
              obsLastFinalRef.current = encoded.slice();
              obsLastStageRef.current = qStage;
              obsLastSentMsRef.current = now;
              sock.sendFrame({
                params: obsLastFinalRef.current,
                allowAutoBlink,
                stageTransform: qStage,
                ts: Date.now(),
              });
            }
          }

          // When driven by background Web Worker while window is hidden/occluded/minimized,
          // skip heavy WebGL rendering & React UI state unless actively recording or snapping.
          if (isBackgroundTick && !activeRecRef.current && !pendingSnapRef.current) {
            return;
          }

          Object.assign(lastFinalParamsRef.current, finalParams);
          const stageView = applyTrackedStageTransform(viewRef.current, trackedStageRef.current);
          const recState = activeRecRef.current;
          const [baseW, baseH] = ASPECT_SIZES[ratioRef.current];
          const renderW = recState ? recState.w : baseW;
          const renderH = recState ? recState.h : baseH;

          renderer.render(finalParams, {
            showMeshWireframe: wireframeRef.current,
            showPivots: false,
            showBounds: false,
            backgroundStyle: 'transparent',
            zoom: stageView.zoom,
            panX: stageView.panX,
            panY: stageView.panY,
            renderWidth: renderW,
            renderHeight: renderH,
          });

          // Synchronous PNG snapshot capture right after WebGL render (never blank!)
          if (pendingSnapRef.current) {
            pendingSnapRef.current = false;
            const [sw, sh] = ASPECT_SIZES[ratioRef.current];
            const out = document.createElement('canvas');
            out.width = sw;
            out.height = sh;
            const ctx = out.getContext('2d');
            if (ctx) {
              ctx.imageSmoothingEnabled = true;
              ctx.imageSmoothingQuality = 'high';
              ctx.drawImage(canvas, 0, 0, sw, sh);
              out.toBlob((blob) => {
                if (!blob) return;
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `南小科_${sw}x${sh}_${formatStamp()}.png`;
                document.body.append(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 45000);
                showToast(`已保存透明 PNG：${a.download}`);
              }, 'image/png');
            }
          }

          // Synchronous video recording frame copy
          if (recState && !recState.ending && now - recState.lastDraw >= 30) {
            recState.lastDraw = now;
            recState.draw();
          }

          // Periodic jaw meter update for Voice tab
          jawTick += dt;
          if (jawTick >= 0.08) {
            jawTick = 0;
            setLiveJaw(finalParams.ParamMouthOpenY);
          }
        };

        const rafTick = (now: number) => {
          if (disposed) return;
          if (rafStalled) {
            rafStalled = false;
            if (!document.hidden && bgTicker?.isRunning()) {
              bgTicker.stop();
            }
          }
          stepFrame(now, false);
          lastRafEndMs = performance.now();
          rafId = requestAnimationFrame(rafTick);
        };

        // Dedicated Web Worker ticker runs ONLY when hidden or rAF actually stalls (>220ms),
        // keeping foreground rAF 100% zero-overhead and stutter-free.
        keepAliveLock = createObsKeepAliveLock();
        bgTicker = createBackgroundTicker((now) => {
          if (!disposed && obsCountRef.current > 0 && obsPrimaryRef.current && (document.hidden || rafStalled)) {
            stepFrame(now, true);
          }
        }, 20);

        syncBackgroundTicker = () => {
          if (!bgTicker || !keepAliveLock || disposed) return;
          const obsActive = obsCountRef.current > 0 && obsPrimaryRef.current;
          if (obsActive) {
            keepAliveLock.acquire();
            if (watchdogTimer === null) {
              watchdogTimer = window.setInterval(() => {
                if (disposed || obsCountRef.current === 0 || !obsPrimaryRef.current) return;
                if (!document.hidden && !rafStalled && performance.now() - lastRafEndMs >= 220) {
                  rafStalled = true;
                  bgTicker?.start();
                }
              }, 220);
            }
            if (document.hidden || rafStalled) {
              bgTicker.start();
            } else {
              bgTicker.stop();
            }
          } else {
            rafStalled = false;
            keepAliveLock.release();
            bgTicker.stop();
            if (watchdogTimer !== null) {
              window.clearInterval(watchdogTimer);
              watchdogTimer = null;
            }
          }
        };
        obsSyncBackgroundTickerRef.current = syncBackgroundTicker;
        document.addEventListener('visibilitychange', syncBackgroundTicker);
        syncBackgroundTicker();

        rafId = requestAnimationFrame(rafTick);
      } catch (err) {
        if (!disposed) {
          setLoadError(`载入南小科 2.7 模型失败：${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };

    void load();
    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      if (watchdogTimer !== null) {
        window.clearInterval(watchdogTimer);
        watchdogTimer = null;
      }
      if (syncBackgroundTicker) {
        document.removeEventListener('visibilitychange', syncBackgroundTicker);
        if (obsSyncBackgroundTickerRef.current === syncBackgroundTicker) {
          obsSyncBackgroundTickerRef.current = null;
        }
      }
      bgTicker?.dispose();
      keepAliveLock?.release();
      webcam.stop();
      audio.stop();
      renderer.dispose();
    };
  }, [pack, showToast]);

  // Actions: Expressions, Vowels, Motions, Coat, Eye Mode
  const selectExpression = useCallback((id: string) => {
    const preset = EXPRESSION_PRESETS.find((e) => e.id === id);
    if (!preset) return;
    setActiveExprId(id);
    setActiveVowelId(null);
    targetExprRef.current = { ParamEyeXD: 0, ...preset.params };
  }, []);

  const selectVowel = useCallback((v: VowelPreset) => {
    setActiveVowelId(v.id);
    targetExprRef.current = { ...(targetExprRef.current || {}), ...v.params };
  }, []);

  const triggerMotion = useCallback((id: string) => {
    const preset = CUTE_MOTION_PRESETS.find((m) => m.id === id);
    if (!preset) return;
    activeMotionRef.current = { preset, elapsed: 0 };
    setActiveMotionId(id);
    setMotionProgress(0);
  }, []);

  const toggleCoat = useCallback(() => {
    if (!outfitAccessoryIds.length) return;
    const nextVisible = !coatWorn;
    setPartStates((prev) => {
      const copy = { ...prev };
      for (const id of outfitAccessoryIds) {
        copy[id] = { visible: nextVisible, opacity: prev[id]?.opacity ?? 1 };
      }
      return copy;
    });
    showToast(nextVisible ? '已穿上白大褂 (A)' : '已脱下白大褂 (A)', 1800);
  }, [coatWorn, outfitAccessoryIds, showToast]);

  const updateTracking = useCallback((patch: Partial<FaceTrackingConfig>) => {
    setTrackingConfig((prev) => mergeTrackingConfig(prev, patch));
  }, []);

  // Keep fresh action refs synced for Open-LLM-VTuber bridge callbacks
  olvActionsRef.current.selectExpression = selectExpression;
  olvActionsRef.current.triggerMotion = triggerMotion;
  olvActionsRef.current.updateTracking = updateTracking;
  olvActionsRef.current.showToast = showToast;
  olvActionsRef.current.setCoat = (worn: boolean) => {
    if (!outfitAccessoryIds.length) return;
    setPartStates((prev) => {
      const copy = { ...prev };
      for (const id of outfitAccessoryIds) {
        copy[id] = { visible: worn, opacity: prev[id]?.opacity ?? 1 };
      }
      return copy;
    });
  };

  // Lifecycle for Open-LLM-VTuber bridge (strictly 3.0 mode only)
  useEffect(() => {
    if (!isV3) return;
    const engine = new OlvBridgeEngine({
      onExpression: (id) => olvActionsRef.current.selectExpression(id),
      onMotion: (id) => olvActionsRef.current.triggerMotion(id),
      onEyeMode: (eyeMode) => olvActionsRef.current.updateTracking({ eyeOverlayMode: eyeMode }),
      onCoat: (worn) => olvActionsRef.current.setCoat(worn),
      onToast: (msg) => olvActionsRef.current.showToast(msg, 3600),
    });
    olvRef.current = engine;
    const sync = () => {
      const snap = engine.getSnapshot();
      setOlvSnap(snap);
      setOlvUrlDraft(snap.wsUrl);
    };
    sync();
    const unsub = engine.subscribe(sync);
    engine.connect();
    return () => {
      unsub();
      engine.dispose();
      if (olvRef.current === engine) olvRef.current = null;
    };
  }, [isV3]);

  useEffect(() => {
    const el = olvFeedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [olvSnap.messages]);

  const resetAllPerform = useCallback(() => {
    activeMotionRef.current = null;
    setActiveMotionId(null);
    setMotionProgress(0);
    updateTracking({ eyeOverlayMode: 'normal' });
    selectExpression('default');
    setActiveVowelId('REST');
  }, [selectExpression, updateTracking]);

  // Camera & Mic controls
  const stopPhone = useCallback((msg = '') => {
    const ws = phoneWsRef.current;
    phoneWsRef.current = null;
    if (ws) {
      ws.onmessage = ws.onclose = ws.onopen = ws.onerror = null;
      try {
        ws.close();
      } catch {}
    }
    phoneFrameRef.current.active = false;
    phoneFrameRef.current.faceFound = false;
    setPhoneState('off');
    if (msg) setDeviceWarn(msg);
  }, []);

  const toggleCamera = useCallback(async () => {
    const tracker = webcamRef.current;
    const videoEl = hiddenVideoRef.current;
    if (!tracker || !videoEl) return;
    setDeviceWarn('');
    if (camActive || camStarting) {
      tracker.stop();
      setCamActive(false);
      setCamStarting(false);
      setFaceDetected(false);
      return;
    }
    stopPhone();
    setCamStarting(true);
    try {
      await tracker.start(videoEl, '当前浏览器无法访问摄像头', () => {
        setCamActive(false);
        setFaceDetected(false);
      });
      setCamActive(true);
      setMode('webcam');
      showToast('面捕已开启，请平视镜头后点「校准」');
    } catch (err) {
      setDeviceWarn(err instanceof Error ? err.message : '无法打开摄像头，请检查权限');
    } finally {
      setCamStarting(false);
    }
  }, [camActive, camStarting, showToast, stopPhone]);

  const toggleMic = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
    setDeviceWarn('');
    if (micActive || micStarting) {
      audio.stop();
      setMicActive(false);
      setMicStarting(false);
      return;
    }
    setMicStarting(true);
    try {
      await audio.start();
      setMicActive(true);
    } catch (err) {
      setDeviceWarn(err instanceof Error ? err.message : '无法打开麦克风，请检查权限');
    } finally {
      setMicStarting(false);
    }
  }, [micActive, micStarting]);

  const handleCalibrate = useCallback(() => {
    if (phoneFrameRef.current.active) {
      phoneFrameRef.current.cal = { ...phoneFrameRef.current.raw, ready: true };
      showToast('已校准 iPhone 面捕基准姿态');
      return;
    }
    webcamRef.current?.calibrateNeutral();
    showToast('已校准头部、距离、眉位与撇嘴零点');
  }, [showToast]);

  // iPhone VTS Bridge (/ws/iphone)
  const togglePhoneConnect = useCallback(() => {
    if (phoneWsRef.current) {
      stopPhone();
      setDeviceWarn('');
      return;
    }
    const ip = phoneIp.trim();
    const port = Number(phonePort);
    const octets = ip.split('.').map(Number);
    const validIp =
      octets.length === 4 &&
      octets.join('.') === ip &&
      octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255);
    if (!validIp || !Number.isInteger(port) || port < 1024 || port > 65535) {
      setDeviceWarn('请填写手机局域网 IPv4 地址和 1024–65535 端口。');
      return;
    }
    if (camActive) {
      webcamRef.current?.stop();
      setCamActive(false);
    }
    setDeviceWarn('');
    setPhoneState('wait');
    const ws = new WebSocket(`ws://${location.host}/ws/iphone`);
    phoneWsRef.current = ws;
    phoneFrameRef.current.active = true;
    phoneFrameRef.current.cal.ready = false;

    ws.onopen = () => {
      if (phoneWsRef.current === ws) ws.send(JSON.stringify({ ip, port }));
    };
    ws.onmessage = (e) => {
      if (phoneWsRef.current !== ws) return;
      try {
        const pkt = JSON.parse(e.data) as PhoneRawPacket;
        if (pkt.error) {
          stopPhone(
            pkt.error === 'timeout'
              ? '未收到手机面捕数据，请核对同一局域网和 VTS 第三方客户端开关。'
              : pkt.error === 'address'
                ? '请核对手机局域网 IP 和端口。'
                : '当前已有其他连接，请只保留一个工作室窗口。'
          );
          return;
        }
        if (!pkt.faceFound) {
          phoneFrameRef.current.faceFound = false;
          setPhoneState('empty');
          return;
        }
        const rot = pkt.rotation ?? { x: 0, y: 0, z: 0 };
        const pos = pkt.position ?? { x: 0, y: 0, z: 0 };
        const bs = pkt.blendShapes ?? {};
        const pf = phoneFrameRef.current;
        pf.raw = { x: rot.x, y: rot.y, z: rot.z, px: pos.x, py: pos.y, pz: pos.z };
        if (!pf.cal.ready) pf.cal = { ...pf.raw, ready: true };
        const cfg = trackingConfigRef.current;
        const mirrorSign = cfg.mirror ? 1 : -1;
        const yaw = clamp((rot.x - pf.cal.x) * cfg.headSensitivity * mirrorSign, -30, 30);
        const pitch = clamp((rot.y - pf.cal.y) * cfg.headSensitivity, -30, 30);
        const roll = clamp((rot.z - pf.cal.z) * cfg.headSensitivity * mirrorSign, -30, 30);
        const browIn = Math.max(0, (bs.browInnerUp ?? 0) - 0.12);
        const browOutL = Math.max(0, (bs.browOuterUpLeft ?? 0) - 0.12);
        const browOutR = Math.max(0, (bs.browOuterUpRight ?? 0) - 0.12);
        const browDnL = bs.browDownLeft ?? 0;
        const browDnR = bs.browDownRight ?? 0;
        const smile = ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) * 0.5;
        const frown = ((bs.mouthFrownLeft ?? 0) + (bs.mouthFrownRight ?? 0)) * 0.5;
        const pucker = clamp((bs.mouthPucker ?? 0) * 1.35 * cfg.mouthSensitivity, 0, 1);
        const funnel = clamp((bs.mouthFunnel ?? 0) * 1.4 * cfg.mouthSensitivity, 0, 1);
        const jaw = clamp(((bs.jawOpen ?? 0) - (bs.mouthClose ?? 0) * 0.45) * 1.65 * cfg.mouthSensitivity, 0, 1);
        const rawBlinkL = 1 - clamp((bs.eyeBlinkLeft ?? 0) * 1.15, 0, 1);
        const rawBlinkR = 1 - clamp((bs.eyeBlinkRight ?? 0) * 1.15, 0, 1);
        const bLY = clamp(browOutL * 0.85 + browIn * 0.55 - browDnL * 1.85, -1, 1);
        const bRY = clamp(browOutR * 0.85 + browIn * 0.55 - browDnR * 1.85, -1, 1);
        const bLA = clamp(browIn * 1.25 - browDnL * 2.0, -1, 1);
        const bRA = clamp(browIn * 1.25 - browDnR * 2.0, -1, 1);

        pf.params = {
          ParamAngleX: yaw,
          ParamAngleY: pitch,
          ParamAngleZ: roll,
          ParamBodyAngleX: clamp(yaw * 0.38, -15, 15),
          ParamBodyAngleY: clamp(pitch * 0.24, -10, 10),
          ParamBodyAngleZ: clamp(roll * 0.44, -12, 12),
          ParamEyeLOpen: cfg.mirror ? rawBlinkR : rawBlinkL,
          ParamEyeROpen: cfg.mirror ? rawBlinkL : rawBlinkR,
          ParamEyeLSmile: clamp(smile * 0.8 + (bs.eyeSquintLeft ?? 0) * 0.5, 0, 1),
          ParamEyeRSmile: clamp(smile * 0.8 + (bs.eyeSquintRight ?? 0) * 0.5, 0, 1),
          ParamBrowLY: cfg.mirror ? bRY : bLY,
          ParamBrowRY: cfg.mirror ? bLY : bRY,
          ParamBrowLAngle: cfg.mirror ? bRA : bLA,
          ParamBrowRAngle: cfg.mirror ? bLA : bRA,
          ParamMouthOpenY: jaw < 0.06 ? 0 : jaw,
          ParamMouthForm: clamp(smile * 1.35 - frown * 2.6 * cfg.mouthSensitivity - pucker * 0.45, -1, 1),
          ParamMouthPucker: pucker,
          ParamMouthFunnel: funnel,
          ParamCheekPuff: clamp((bs.cheekPuff ?? 0) * 1.4, 0, 1),
          ParamCheek: clamp(0.2 + smile * 0.5, 0, 0.9),
        };
        pf.stage = {
          panX: clamp(((pos.x - pf.cal.px) / 40) * cfg.positionSensitivity * mirrorSign, -0.45, 0.45),
          panY: clamp(((pos.y - pf.cal.py) / 40) * cfg.positionSensitivity, -0.38, 0.38),
          scale: clamp(1 - ((pos.z - pf.cal.pz) / 60) * cfg.zoomSensitivity, 0.65, 1.55),
        };
        pf.faceFound = true;
        setPhoneState('face');
      } catch {
        // ignore malformed packets
      }
    };
    ws.onclose = () => {
      if (phoneWsRef.current === ws) stopPhone('手机连接已断开，请检查网络和 VTS 设置。');
    };
  }, [camActive, phoneIp, phonePort, stopPhone]);

  // Local Web Speech TTS
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const populate = () => {
      const list = window.speechSynthesis
        .getVoices()
        .filter((v) => v.localService)
        .sort((a, b) => Number(/^zh/i.test(b.lang)) - Number(/^zh/i.test(a.lang)));
      setTtsVoices(list);
    };
    populate();
    window.speechSynthesis.addEventListener?.('voiceschanged', populate);
    return () => window.speechSynthesis.removeEventListener?.('voiceschanged', populate);
  }, []);

  const stopTts = useCallback(() => {
    if (utterRef.current) {
      utterRef.current.onstart = utterRef.current.onend = utterRef.current.onerror = utterRef.current.onboundary = null;
      utterRef.current = null;
    }
    ttsMouthRef.current.active = false;
    setTtsSpeaking(false);
    try {
      window.speechSynthesis?.cancel();
    } catch {}
  }, []);

  const toggleTts = useCallback(() => {
    if (ttsSpeaking) {
      stopTts();
      return;
    }
    const voice = ttsVoices[ttsVoiceIdx];
    if (!voice || !ttsText.trim()) return;
    const u = new SpeechSynthesisUtterance(ttsText.trim());
    u.voice = voice;
    u.lang = voice.lang;
    u.rate = ttsRate;
    u.onstart = () => {
      ttsMouthRef.current = { active: true, rate: ttsRate, beat: 1, phase: 0 };
      setTtsSpeaking(true);
    };
    u.onboundary = () => {
      ttsMouthRef.current.beat = 1;
    };
    u.onend = () => stopTts();
    u.onerror = () => stopTts();
    utterRef.current = u;
    window.speechSynthesis.speak(u);
  }, [stopTts, ttsRate, ttsSpeaking, ttsText, ttsVoiceIdx, ttsVoices]);

  // Recording & PNG Export
  const resolveRecordMime = useCallback(
    (fmt: RecordFormatId, withAudio: boolean): string => {
      if (typeof window === 'undefined' || !window.MediaRecorder) return '';
      const alpha = fmt === 'alpha' || fmt === 'alpha2k' || fmt === 'lite';
      const list = alpha
        ? [`video/webm;codecs=vp9${withAudio ? ',opus' : ''}`, `video/webm;codecs=vp8${withAudio ? ',opus' : ''}`]
        : [
            `video/mp4;codecs=avc1.420028${withAudio ? ',mp4a.40.2' : ''}`,
            `video/mp4;codecs=avc1.4d0028${withAudio ? ',mp4a.40.2' : ''}`,
            'video/mp4',
            `video/webm;codecs=vp9${withAudio ? ',opus' : ''}`,
          ];
      return list.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    },
    []
  );

  const stopRecording = useCallback(
    (reason = '') => {
      const r = activeRecRef.current;
      if (!r || r.ending) return;
      r.ending = true;
      window.clearInterval(r.clock);
      if (r.rec.state !== 'inactive') r.rec.stop();
      r.releaseAudio?.();
      r.voiceStream?.getTracks().forEach((t) => t.stop());
      r.stream.getTracks().forEach((t) => t.stop());
      if (reason) showToast(reason, 4500);
    },
    [showToast]
  );

  const startRecording = useCallback(async () => {
    const glCanvas = glCanvasRef.current;
    if (!ready || !glCanvas || activeRecRef.current) return;
    if (recordFormat === 'preview' && bg === 'check') {
      showToast('透明棋盘仅供预览，请换一个底色或选择「透明背景 · WebM」');
      return;
    }
    const mime = resolveRecordMime(recordFormat, recordAudio);
    if (!mime) {
      showToast('当前浏览器不支持该录制格式，请更换格式或使用 OBS');
      return;
    }
    let voiceStream: MediaStream | null = null;
    let releaseAudio: (() => void) | null = null;
    let recAudioTrack: MediaStreamTrack | null = null;
    try {
      if (recordAudio) {
        if (micActive || (!isV3 && olvSnap.connState !== 'connected')) {
          voiceStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        }
        const aiRec =
          (isV3 || olvSnap.connState === 'connected') && olvRef.current
            ? olvRef.current.createRecordingAudioStream(voiceStream)
            : null;
        if (aiRec) {
          releaseAudio = aiRec.release;
          recAudioTrack = aiRec.stream.getAudioTracks()[0] ?? null;
        } else if (voiceStream) {
          recAudioTrack = voiceStream.getAudioTracks()[0] ?? null;
        }
      }
      const transparent = recordFormat === 'alpha' || recordFormat === 'alpha2k' || recordFormat === 'lite';
      const [w, h] = resolveRecordSize(ratio, recordFormat);
      const comp = document.createElement('canvas');
      comp.width = w;
      comp.height = h;
      const ctx = comp.getContext('2d', { alpha: transparent })!;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      const bgKind: Exclude<DeskBgId, 'check'> | null = transparent
        ? null
        : recordFormat === 'preview'
          ? (bg as Exclude<DeskBgId, 'check'>)
          : (recordFormat as Exclude<DeskBgId, 'check'>);
      const layer = bgKind ? renderDeskBackdrop(bgKind, w, h) : null;

      // Render an immediate native-resolution WebGL frame before frame 0 capture so even 2K/lite starts 1:1 sharp
      if (rendererRef.current && (glCanvas.width !== w || glCanvas.height !== h)) {
        const stageView = applyTrackedStageTransform(viewRef.current, trackedStageRef.current);
        rendererRef.current.render(lastFinalParamsRef.current, {
          showMeshWireframe: wireframeRef.current,
          showPivots: false,
          showBounds: false,
          backgroundStyle: 'transparent',
          zoom: stageView.zoom,
          panX: stageView.panX,
          panY: stageView.panY,
          renderWidth: w,
          renderHeight: h,
        });
      }

      const draw = () => {
        if (layer) ctx.drawImage(layer, 0, 0);
        else ctx.clearRect(0, 0, w, h);
        ctx.drawImage(glCanvas, 0, 0, w, h);
      };
      draw();

      const stream = comp.captureStream(30);
      if (recAudioTrack) stream.addTrack(recAudioTrack);
      const videoBitsPerSecond =
        recordFormat === 'alpha2k'
          ? 28_000_000
          : recordFormat === 'alpha'
            ? 18_000_000
            : recordFormat === 'lite'
              ? 6_500_000
              : 16_000_000;
      const recOptions: MediaRecorderOptions & { videoKeyFrameIntervalDuration?: number } = {
        mimeType: mime,
        videoKeyFrameIntervalDuration: 2000,
        videoBitsPerSecond,
        audioBitsPerSecond: 128_000,
      };
      const rec = new MediaRecorder(stream, recOptions);

      const state = {
        draw,
        w,
        h,
        rec,
        stream,
        voiceStream,
        releaseAudio,
        chunks: [] as Blob[],
        transparent,
        lastDraw: 0,
        startMs: performance.now(),
        clock: 0,
        ending: false,
      };
      rec.ondataavailable = (ev) => {
        if (ev.data?.size) state.chunks.push(ev.data);
      };
      rec.onstop = async () => {
        window.clearInterval(state.clock);
        activeRecRef.current = null;
        setRecording(false);
        setRecSec(0);
        const isWebm = mime.includes('webm');
        const ext = isWebm ? 'webm' : 'mp4';
        const rawBlob = new Blob(state.chunks, { type: `video/${ext}` });
        if (!rawBlob.size) {
          showToast('未生成有效片段，请重试或使用 OBS');
          return;
        }
        const stats: WebMStats = {};
        const finalBlob = isWebm ? await finishWebM(rawBlob, stats) : rawBlob;
        const url = URL.createObjectURL(finalBlob);
        const name = `南小科_${w}x${h}_${formatStamp()}.${ext}`;
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.append(a);
        a.click();
        a.remove();
        setLastClip((prev) => {
          if (prev) URL.revokeObjectURL(prev.url);
          return { url, name };
        });
        showToast(`已保存录制片段：${name}`, 4500);
      };

      state.clock = window.setInterval(() => {
        const s = Math.floor((performance.now() - state.startMs) / 1000);
        setRecSec(s);
        if (s >= 300) stopRecording('达到 5 分钟上限，已自动停止录制');
      }, 250);

      activeRecRef.current = state;
      rec.start(350);
      setRecording(true);
      setRecSec(0);
    } catch {
      releaseAudio?.();
      voiceStream?.getTracks().forEach((t) => t.stop());
      showToast('无法启动录制，请检查麦克风权限或更换格式');
    }
  }, [bg, isV3, micActive, olvSnap.connState, ratio, ready, recordAudio, recordFormat, resolveRecordMime, showToast, stopRecording]);

  const stopAllCapture = useCallback(() => {
    stopTts();
    stopPhone();
    if (camActive) {
      webcamRef.current?.stop();
      setCamActive(false);
      setFaceDetected(false);
    }
    if (micActive) {
      audioRef.current?.stop();
      setMicActive(false);
    }
    if (recording) stopRecording('已停止采集并保存录制');
    showToast('已停止全部采集');
  }, [camActive, micActive, recording, showToast, stopPhone, stopRecording, stopTts]);

  // Framing helpers
  const applyPose = useCallback((p: PoseId) => {
    setPose(p);
    setView({ ...POSE_VIEWS[p] });
  }, []);

  const setZoomStep = useCallback((nextStep: number) => {
    const s = clamp(nextStep, -6, 25);
    setPose(null);
    setView((prev) => {
      const nextZoom = stepToZoom(s);
      const k = nextZoom / prev.zoom;
      return { zoom: nextZoom, panX: clamp(prev.panX * k, -3, 3), panY: clamp(prev.panY * k, -3, 3), step: s };
    });
  }, []);

  // Stage pointer drag + wheel zoom + cursor look
  const onStagePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = {
      active: true,
      x: e.clientX,
      y: e.clientY,
      panX: viewRef.current.panX,
      panY: viewRef.current.panY,
    };
  }, []);

  const onStagePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const nx = clamp(((e.clientX - rect.left) / rect.width) * 2 - 1, -1, 1);
      const ny = clamp(-(((e.clientY - rect.top) / rect.height) * 2 - 1), -1, 1);
      cursorTargetRef.current = { x: nx, y: ny };
    }
    if (!dragRef.current.active || rect.width <= 0 || rect.height <= 0) return;
    const dx = ((e.clientX - dragRef.current.x) / rect.width) * 2;
    const dy = -((e.clientY - dragRef.current.y) / rect.height) * 2;
    setPose(null);
    setView((prev) => ({
      ...prev,
      panX: clamp(dragRef.current.panX + dx, -3, 3),
      panY: clamp(dragRef.current.panY + dy, -3, 3),
    }));
  }, []);

  const onStagePointerUp = useCallback(() => {
    dragRef.current.active = false;
  }, []);

  const onStageWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>) => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 1 : -1;
      setZoomStep(zoomToStep(viewRef.current.zoom) + delta);
    },
    [setZoomStep]
  );

  // Global keyboard shortcuts (1.4 + 2.7 hotkeys!)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!ready || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input:not([type=range]), textarea, select')) return;
      if (modal) {
        if (e.key === 'Escape') setModal(null);
        return;
      }
      const k = e.key.toUpperCase();
      if (/^[1-8]$/.test(k)) {
        const idx = Number(k) - 1;
        const expr = EXPRESSION_PRESETS[idx];
        if (expr) {
          if (e.shiftKey && !heldKeyRef.current) {
            heldKeyRef.current = { code: e.code, prevExpr: activeExprIdRef.current };
          }
          selectExpression(expr.id);
          e.preventDefault();
        }
        return;
      }
      if (e.shiftKey) return;
      const motion = CUTE_MOTION_PRESETS.find((m) => m.hotkey === k);
      if (motion) {
        triggerMotion(motion.id);
        e.preventDefault();
        return;
      }
      if (k === 'A') {
        toggleCoat();
        e.preventDefault();
      } else if (k === 'T') {
        setInspectorOpen((v) => !v);
        e.preventDefault();
      } else if (k === 'F') {
        setFocusMode((v) => !v);
        e.preventDefault();
      } else if (k === 'ESCAPE') {
        if (focusMode) setFocusMode(false);
        else if (inspectorOpen) setInspectorOpen(false);
      } else if (k === 'R') {
        resetAllPerform();
        e.preventDefault();
      } else if (k === '0') {
        applyPose('half');
        e.preventDefault();
      } else if (k === 'W') {
        setWireframe((v) => !v);
        e.preventDefault();
      } else if (k === 'P') {
        pendingSnapRef.current = true;
        e.preventDefault();
      } else if (e.key === '?') {
        setModal('keys');
        e.preventDefault();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (heldKeyRef.current && e.code === heldKeyRef.current.code) {
        const prev = heldKeyRef.current.prevExpr;
        heldKeyRef.current = null;
        selectExpression(prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [applyPose, focusMode, inspectorOpen, modal, ready, resetAllPerform, selectExpression, toggleCoat, triggerMotion]);

  const handleCopyObs = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(obsUrl);
      showToast(`已复制 OBS 透明源链接 · 建议宽高 ${dims[0]} × ${dims[1]}`, 4600);
    } catch {
      setModal('copyFallback');
    }
  }, [dims, obsUrl, showToast]);

  const anyCapturing = camActive || micActive || phoneState !== 'off' || recording || ttsSpeaking;
  const liveMouthBusy = camActive || phoneState === 'face' || micActive || ttsSpeaking || mode === 'demo';
  const obsConnState = !obsStatus.available
    ? 'error'
    : obsStatus.studioCount > 1 && obsStatus.isPrimary === false
      ? 'error'
      : obsStatus.obsCount > 0
        ? 'on'
        : '';
  const obsConnLabel = !obsStatus.available
    ? '本地服务未连接'
    : obsStatus.studioCount > 1 && obsStatus.isPrimary === false
      ? '请只保留一个工作室'
      : obsStatus.obsCount > 0
        ? `OBS 已连接${obsStatus.obsCount > 1 ? ` × ${obsStatus.obsCount}` : ''}`
        : 'OBS 未连接';

  // Group 57 parts cleanly for Inspector Layers tab
  const groupedLayers = useMemo(() => {
    if (!manifest) return [];
    const q = layerSearch.trim().toLowerCase();
    const groups: Array<{ title: string; items: typeof manifest.parts }> = [
      { title: '衣装与身体', items: [] },
      { title: '头发与头饰', items: [] },
      { title: '脸部与眉毛', items: [] },
      { title: '嘴部', items: [] },
      { title: '右眼', items: [] },
      { title: '左眼', items: [] },
    ];
    for (const pt of manifest.parts) {
      const textMatch = !q || `${pt.nameZh} ${pt.name} ${pt.id}`.toLowerCase().includes(q);
      if (!textMatch) continue;
      if (pt.id.startsWith('eye_R_')) groups[4].items.push(pt);
      else if (pt.id.startsWith('eye_L_')) groups[5].items.push(pt);
      else if (pt.id.startsWith('mouth_')) groups[3].items.push(pt);
      else if (pt.group === 'hair' || pt.id.startsWith('hair_')) groups[1].items.push(pt);
      else if (pt.group === 'head' || pt.group === 'face') groups[2].items.push(pt);
      else groups[0].items.push(pt);
    }
    return groups.filter((g) => g.items.length > 0);
  }, [layerSearch, manifest]);

  const activeParamList =
    paramSubTab === 'pose' ? POSE_PARAMS : paramSubTab === 'eyes' ? EYE_PARAMS : MOUTH_PARAMS;

  const armDeg = trackingConfig.armRestAngle ?? 0;

  return (
    <div className={`nx-desk${focusMode ? ' focus' : ''}`}>
      {/* Hidden non-throttled webcam video element for MediaPipe */}
      <video
        ref={hiddenVideoRef}
        playsInline
        autoPlay
        muted
        aria-hidden="true"
        style={{ position: 'fixed', top: 0, left: 0, width: 1, height: 1, opacity: 0.001, pointerEvents: 'none' }}
      />

      {/* Top Studio Header */}
      <header>
        <div className="brand">
          <BrandMark />
          <strong>南小科</strong>
          <span>{isV3 ? 'AI 直播工作室 3.0' : '直播工作室 2.7'}</span>
        </div>
        <div className="header-right">
          {anyCapturing && (
            <button type="button" className="danger-soft" onClick={stopAllCapture}>
              <DeskIcon name="stop" />
              <span>停止采集</span>
            </button>
          )}
          <span className="connection" data-state={obsConnState} title={obsConnLabel}>
            <b />
            <span>{obsConnLabel}</span>
          </span>
          <button
            type="button"
            className="tune-btn"
            aria-expanded={inspectorOpen}
            title="参数、图层、物理与说话 (T)"
            onClick={() => setInspectorOpen((v) => !v)}
          >
            <DeskIcon name="tune" />
            <span>模型调校</span>
          </button>
          <button type="button" className="ghost" onClick={() => setModal('help')}>
            <DeskIcon name="help" />
            <span>使用说明</span>
          </button>
          <button type="button" className="primary" onClick={() => void handleCopyObs()}>
            <DeskIcon name="link" />
            <span>复制 OBS 链接</span>
          </button>
        </div>
      </header>

      {/* Main 3-Column Workspace */}
      <div className="workspace">
        {/* LEFT COLUMN: Tracking + Composition / Outfit */}
        <aside className="controls left">
          <section className="card card-tracking">
            <h2>
              <DeskIcon name="scan" />
              动作驱动
              <button
                type="button"
                className="text"
                aria-expanded={phonePanelOpen}
                onClick={() => {
                  if (!phonePanelOpen && camActive) {
                    showToast('请先停止电脑面捕');
                    return;
                  }
                  if (phonePanelOpen) stopPhone();
                  setPhonePanelOpen((v) => !v);
                }}
              >
                {phonePanelOpen ? '换用摄像头' : 'iPhone 面捕'}
              </button>
            </h2>

            <div className="inputbox">
              <div className="inputline">
                <span className={`dot${faceDetected || phoneState === 'face' ? ' on' : ''}`} />
                <span>
                  {phonePanelOpen
                    ? phoneState === 'face'
                      ? '手机已捕捉人脸'
                      : phoneState === 'empty'
                        ? '手机等待人脸'
                        : phoneState === 'wait'
                          ? '正在连接手机'
                          : 'iPhone 未连接'
                    : camStarting
                      ? '正在开启摄像头'
                      : camActive
                        ? faceDetected
                          ? '摄像头已捕捉人脸'
                          : '等待人脸进入画面'
                        : '摄像头已关闭'}
                </span>
                <button
                  type="button"
                  className="text"
                  disabled={!faceDetected && phoneState !== 'face'}
                  onClick={handleCalibrate}
                >
                  校准
                </button>
              </div>

              {phonePanelOpen ? (
                <div className="phone-panel">
                  <div className="phone-fields">
                    <label>
                      手机局域网 IP
                      <input
                        type="text"
                        value={phoneIp}
                        disabled={phoneState !== 'off'}
                        onChange={(e) => setPhoneIp(e.target.value)}
                        placeholder="192.168.1.20"
                        maxLength={15}
                        inputMode="decimal"
                      />
                    </label>
                    <label>
                      端口
                      <input
                        type="text"
                        value={phonePort}
                        disabled={phoneState !== 'off'}
                        onChange={(e) => setPhonePort(e.target.value)}
                        maxLength={5}
                        inputMode="numeric"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    className={`wide primary${phoneState !== 'off' ? ' active' : ''}`}
                    style={{ marginTop: 9 }}
                    onClick={togglePhoneConnect}
                  >
                    {phoneState !== 'off' ? '断开连接' : '连接 iPhone'}
                  </button>
                  <p style={{ marginTop: 7 }}>同一局域网，请在手机 VTube Studio 开启「3rd Party PC Clients」。</p>
                </div>
              ) : (
                <button
                  type="button"
                  className={`wide primary${camActive || camStarting ? ' active' : ''}`}
                  disabled={!ready}
                  onClick={() => void toggleCamera()}
                >
                  <DeskIcon name="camera" />
                  <span>{camStarting ? '取消启动' : camActive ? '停止面捕' : '开启面捕'}</span>
                </button>
              )}
            </div>

            <div className="ctrl">
              <span>
                <DeskIcon name="mic" />
                音量驱动口型
              </span>
              <button
                type="button"
                className="switch"
                role="switch"
                aria-checked={micActive}
                onClick={() => void toggleMic()}
              />
            </div>

            <div className="ctrl">
              <span>
                <DeskIcon name="mirror" />
                镜像动作
              </span>
              <button
                type="button"
                className="switch"
                role="switch"
                aria-checked={trackingConfig.mirror}
                onClick={() => updateTracking({ mirror: !trackingConfig.mirror })}
              />
            </div>

            <div className="ctrl spatial">
              <button
                type="button"
                className="show-space"
                aria-expanded={showSense}
                onClick={() => setShowSense((v) => !v)}
              >
                <DeskIcon name="down" />
                灵敏度
              </button>
              <span className="space-caption">空间跟随</span>
              <button
                type="button"
                className="switch"
                role="switch"
                aria-checked={trackingConfig.positionTracking}
                onClick={() => updateTracking({ positionTracking: !trackingConfig.positionTracking })}
              />
            </div>

            {showSense && (
              <div className="space-sliders">
                {(
                  [
                    ['smoothing', '平滑度', 0.05, 0.85, 0.02, 0.35],
                    ['headSensitivity', '头部增益', 0.5, 2.0, 0.05, 1.15],
                    ['mouthSensitivity', '表情增益', 0.5, 2.0, 0.05, 1.15],
                    ['positionSensitivity', '位置平移', 0, 2.0, 0.05, 1.0],
                    ['zoomSensitivity', '距离缩放', 0, 2.0, 0.05, 1.0],
                  ] as const
                ).map(([key, label, min, max, step, def]) => {
                  const val = trackingConfig[key] as number;
                  const pct = ((val - min) / (max - min)) * 100;
                  const disabled =
                    !trackingConfig.positionTracking &&
                    (key === 'positionSensitivity' || key === 'zoomSensitivity');
                  return (
                    <label key={key} className="scale">
                      <span>{label}</span>
                      <input
                        type="range"
                        min={min}
                        max={max}
                        step={step}
                        value={val}
                        disabled={disabled}
                        style={{ '--pct': `${pct}%` } as React.CSSProperties}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (key === 'mouthSensitivity') {
                            updateTracking({ mouthSensitivity: v, eyeSensitivity: v });
                          } else {
                            updateTracking({ [key]: v });
                          }
                        }}
                        onDoubleClick={() => {
                          if (key === 'mouthSensitivity') {
                            updateTracking({ mouthSensitivity: def, eyeSensitivity: def });
                          } else {
                            updateTracking({ [key]: def });
                          }
                        }}
                      />
                      <output>{val.toFixed(2)}</output>
                    </label>
                  );
                })}
                <p>
                  <span>双击滑杆可恢复单项</span>
                  <button
                    type="button"
                    className="text"
                    onClick={() =>
                      updateTracking({
                        smoothing: 0.35,
                        headSensitivity: 1.15,
                        mouthSensitivity: 1.15,
                        eyeSensitivity: 1.15,
                        positionSensitivity: 1.0,
                        zoomSensitivity: 1.0,
                      })
                    }
                  >
                    恢复默认
                  </button>
                </p>
              </div>
            )}

            <div className="mode-line">
              <span>无相机模式</span>
            </div>
            <div className="segments">
              {(
                [
                  ['manual', '手动'],
                  ['cursor', '跟随'],
                  ['demo', '演示'],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={!camActive && phoneState === 'off' && mode === m}
                  onClick={() => {
                    if (camActive) {
                      webcamRef.current?.stop();
                      setCamActive(false);
                      setFaceDetected(false);
                    }
                    stopPhone();
                    setMode(m);
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {deviceWarn && (
              <div className="warn" role="alert">
                {deviceWarn}
              </div>
            )}
          </section>

          <section className="card">
            <h2>
              <DeskIcon name="frame" />
              画面构图
              <button type="button" className="text" onClick={() => applyPose('half')}>
                <DeskIcon name="recenter" />
                复位
              </button>
            </h2>
            <div className="poses">
              {(
                [
                  ['full', '全身'],
                  ['half', '半身'],
                  ['near', '特写'],
                ] as const
              ).map(([p, label]) => (
                <button key={p} type="button" aria-pressed={pose === p} onClick={() => applyPose(p)}>
                  <DeskIcon name={p} />
                  {label}
                </button>
              ))}
            </div>
            <div className="zoom-row">
              <span>缩放</span>
              <output>{Math.round(view.zoom * 100)}%</output>
            </div>
            <div className="scale">
              <button type="button" aria-label="缩小" onClick={() => setZoomStep(view.step - 1)}>
                <DeskIcon name="minus" />
              </button>
              <input
                type="range"
                min={-6}
                max={25}
                value={view.step}
                style={{ '--pct': `${((view.step + 6) / 31) * 100}%` } as React.CSSProperties}
                onChange={(e) => setZoomStep(Number(e.target.value))}
                onDoubleClick={() => applyPose('half')}
              />
              <button type="button" aria-label="放大" onClick={() => setZoomStep(view.step + 1)}>
                <DeskIcon name="plus" />
              </button>
            </div>

            {/* 2.7 Outfit & Resting Arm Angle Controls */}
            <div className="outfit-block">
              <div className="ctrl">
                <span>
                  <DeskIcon name="coat" />
                  白大褂 (A)
                </span>
                <button
                  type="button"
                  className="switch"
                  role="switch"
                  aria-checked={coatWorn}
                  onClick={toggleCoat}
                />
              </div>
              <div className="arm-angle-row">
                <div className="zoom-row">
                  <span>手臂角度（背后 ↔ 张开）</span>
                  <output>{`${armDeg > 0 ? '+' : ''}${armDeg}°`}</output>
                </div>
                <div className="scale">
                  <input
                    type="range"
                    min={-28}
                    max={32}
                    step={1}
                    value={armDeg}
                    title="双击归零"
                    style={{ '--pct': `${((armDeg + 28) / 60) * 100}%` } as React.CSSProperties}
                    onChange={(e) => updateTracking({ armRestAngle: Number(e.target.value) })}
                    onDoubleClick={() => updateTracking({ armRestAngle: 0 })}
                  />
                </div>
              </div>
            </div>

            <div className="tip">
              <DeskIcon name="hand" />
              拖动角色调整位置，滚轮缩放
            </div>
          </section>
        </aside>

        {/* CENTER STAGE */}
        <main aria-label="南小科预览">
          <div className="stage-head">
            <div className="stage-label">
              <span className="tiny-dot" />
              <span>实时预览</span>
            </div>
            <div className="segments">
              {(
                [
                  ['v', 'vertical', '3:4'],
                  ['h', 'horizontal', '16:9'],
                  ['s', 'square', '1:1'],
                ] as const
              ).map(([r, ico, label]) => (
                <button
                  key={r}
                  type="button"
                  disabled={recording}
                  aria-pressed={ratio === r}
                  onClick={() => {
                    setRatio(r);
                    if (obsStatus.obsCount > 0) {
                      const [nw, nh] = ASPECT_SIZES[r];
                      showToast(`记得把 OBS 浏览器源宽高同步改为 ${nw} × ${nh}`);
                    }
                  }}
                >
                  <DeskIcon name={ico} />
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="icon-button"
              title={focusMode ? '退出专注预览 (Esc)' : '专注预览 (F)'}
              onClick={() => setFocusMode((v) => !v)}
            >
              <DeskIcon name={focusMode ? 'shrink' : 'expand'} />
            </button>
          </div>

          <div className="stage-surface" ref={surfaceRef}>
            <div
              className="screen"
              data-bg={bg}
              style={{ width: screenPx.w, height: screenPx.h }}
              onPointerDown={onStagePointerDown}
              onPointerMove={onStagePointerMove}
              onPointerUp={onStagePointerUp}
              onPointerCancel={onStagePointerUp}
              onDoubleClick={() => applyPose('half')}
              onWheel={onStageWheel}
            >
              <div className="backdrop" ref={backdropHostRef} />
              <canvas
                ref={glCanvasRef}
                width={dims[0]}
                height={dims[1]}
                className="stage-canvas"
              />
              {!ready && (
                <div className="loading-veil" role="status">
                  {loadError ? (
                    <>
                      <b>{loadError}</b>
                      <button type="button" className="outline" onClick={() => location.reload()}>
                        重新加载
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="spinner" />
                      <b>{isV3 ? '正在载入南小科 3.0' : '正在载入南小科 2.7'}</b>
                    </>
                  )}
                </div>
              )}
              {isV3 && showSubtitle && (olvSnap.activeSubtitle || olvSnap.phase === 'thinking') && (
                <div className={`olv-subtitle${olvSnap.phase === 'thinking' ? ' is-thinking' : ''}`}>
                  <div className="olv-sub-meta">
                    <strong>{olvSnap.activeSpeaker || '南小科'}</strong>
                    {olvSnap.phase === 'thinking' ? (
                      <span className="olv-sub-tag">思考中…</span>
                    ) : (
                      olvSnap.lastTags.slice(0, 3).map((t, i) => (
                        <span key={`${t}-${i}`} className="olv-sub-tag">
                          {t}
                        </span>
                      ))
                    )}
                  </div>
                  {olvSnap.activeSubtitle && <p>{olvSnap.activeSubtitle}</p>}
                </div>
              )}
              {wireframe && (
                <button type="button" className="wire-exit" onClick={() => setWireframe(false)}>
                  退出线框　W
                </button>
              )}
              {recording && (
                <button type="button" className="recflag" onClick={() => stopRecording()}>
                  <b />
                  <time>
                    {String(Math.floor(recSec / 60)).padStart(2, '0')}:
                    {String(recSec % 60).padStart(2, '0')}
                  </time>
                </button>
              )}
            </div>
          </div>

          <div className="stage-foot">
            <span>预览背景</span>
            <div className="paints" role="group" aria-label="预览底色">
              {(
                [
                  ['mint', '薄荷'],
                  ['peach', '杏橙'],
                  ['slate', '深海'],
                  ['check', '透明棋盘'],
                  ['blue', '纯蓝'],
                  ['pink', '洋红'],
                ] as const
              ).map(([id, title]) => (
                <button
                  key={id}
                  type="button"
                  className="swatch"
                  data-bg={id}
                  title={title}
                  aria-label={title}
                  aria-pressed={bg === id}
                  disabled={recording && recordFormat === 'preview'}
                  onClick={() => setBg(id)}
                />
              ))}
            </div>
            <span className="dimensions">
              {dims[0]} × {dims[1]}
            </span>
          </div>
        </main>

        {/* RIGHT COLUMN: Performance Cards OR Model Tuning Inspector */}
        <aside className="controls right">
          {inspectorOpen ? (
            <section className="card inspector-card" aria-label="模型调校">
              <h2>
                <DeskIcon name="tune" />
                模型调校
                <button type="button" className="text" onClick={() => setInspectorOpen(false)}>
                  <DeskIcon name="back" />
                  返回表演
                </button>
              </h2>

              <nav className="tune-tabs" role="tablist">
                {(
                  [
                    ['params', '参数'],
                    ['layers', '图层'],
                    ['physics', '物理'],
                    ['voice', '说话'],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={tuneTab === id}
                    onClick={() => setTuneTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </nav>

              <div className="inspector-body">
                {tuneTab === 'physics' && (
                  <>
                    <div className="tune-head">
                      <strong>动态效果</strong>
                      <button
                        type="button"
                        className="preset-btn"
                        onClick={() => {
                          setPhysicsConfig((prev) => ({ ...prev, ...LIGHT_PHYSICS }));
                          showToast('已应用轻柔预设', 1800);
                        }}
                      >
                        轻柔预设
                      </button>
                      <button
                        type="button"
                        className="text"
                        onClick={() => {
                          setPhysicsConfig({ ...DEFAULT_PHYSICS });
                          showToast('物理设置已恢复默认', 1600);
                        }}
                      >
                        恢复默认
                      </button>
                    </div>
                    <div className="phys-switch">
                      {(
                        [
                          ['enabled', '开启物理模拟'],
                          ['breathEnabled', '自动呼吸'],
                          ['autoBlink', '自动眨眼'],
                        ] as const
                      ).map(([k, label]) => (
                        <div key={k} className="ctrl">
                          <span>{label}</span>
                          <button
                            type="button"
                            className="switch"
                            role="switch"
                            aria-checked={Boolean(physicsConfig[k])}
                            onClick={() => setPhysicsConfig((prev) => ({ ...prev, [k]: !prev[k] }))}
                          />
                        </div>
                      ))}
                    </div>
                    <div className="knobs">
                      {(
                        [
                          ['hairStiffness', '发丝弹性', 0.4, 2.4, 0.05, DEFAULT_PHYSICS.hairStiffness],
                          ['hairDamping', '发丝阻尼', 0.2, 1.6, 0.04, DEFAULT_PHYSICS.hairDamping],
                          ['clothIntensity', '布料裙摆', 0, 1.5, 0.05, DEFAULT_PHYSICS.clothIntensity],
                          ['bustIntensity', '整体胸部物理', 0, 1.5, 0.05, DEFAULT_PHYSICS.bustIntensity],
                          ['bustSoftness', '胸部柔软度', 0.3, 1.8, 0.05, DEFAULT_PHYSICS.bustSoftness],
                          ['eyeJellyIntensity', '眼神高光弹性', 0, 2.0, 0.05, DEFAULT_PHYSICS.eyeJellyIntensity],
                          ['breathSpeed', '呼吸频率', 0.4, 2.0, 0.05, DEFAULT_PHYSICS.breathSpeed],
                          ['blinkInterval', '眨眼间隔(秒)', 1.5, 7.0, 0.1, DEFAULT_PHYSICS.blinkInterval],
                        ] as const
                      ).map(([k, label, min, max, step, def]) => {
                        const val = physicsConfig[k] as number;
                        return (
                          <label key={k} className="knob scale">
                            <span>{label}</span>
                            <input
                              type="range"
                              min={min}
                              max={max}
                              step={step}
                              value={val}
                              style={{ '--pct': `${((val - min) / (max - min)) * 100}%` } as React.CSSProperties}
                              onChange={(e) => setPhysicsConfig((prev) => ({ ...prev, [k]: Number(e.target.value) }))}
                              onDoubleClick={() => setPhysicsConfig((prev) => ({ ...prev, [k]: def }))}
                            />
                            <output>{val.toFixed(2)}</output>
                          </label>
                        );
                      })}
                    </div>
                  </>
                )}

                {tuneTab === 'params' && (
                  <>
                    <div className="tune-head">
                      <strong>参数微调</strong>
                      <button
                        type="button"
                        className="text"
                        onClick={() => {
                          setParamOffsets({});
                          showToast('参数偏移已全部归零', 1600);
                        }}
                      >
                        全部归零
                      </button>
                    </div>
                    <p className="aside-note">在当前姿态上叠加微调偏移，可配合面捕使用，双击滑杆归零。</p>
                    <div className="segments">
                      {(
                        [
                          ['pose', '姿态'],
                          ['eyes', '眉眼'],
                          ['mouth', '嘴与脸颊'],
                        ] as const
                      ).map(([t, label]) => (
                        <button
                          key={t}
                          type="button"
                          aria-pressed={paramSubTab === t}
                          onClick={() => setParamSubTab(t)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className="knobs">
                      {activeParamList.map((pid) => {
                        const def = PARAM_DEFINITIONS.find((d) => d.id === pid);
                        if (!def) return null;
                        const val = paramOffsets[pid] ?? 0;
                        const span = def.max - def.min;
                        const lo = -span * 0.5;
                        const hi = span * 0.5;
                        const pct = ((val - lo) / (hi - lo)) * 100;
                        return (
                          <label key={pid} className="knob scale">
                            <span>{def.labelZh}</span>
                            <input
                              type="range"
                              min={lo}
                              max={hi}
                              step={def.step}
                              value={val}
                              style={{ '--pct': `${pct}%` } as React.CSSProperties}
                              onChange={(e) =>
                                setParamOffsets((prev) => ({ ...prev, [pid]: Number(e.target.value) }))
                              }
                              onDoubleClick={() => setParamOffsets((prev) => ({ ...prev, [pid]: 0 }))}
                            />
                            <output>
                              {val >= 0 ? '+' : ''}
                              {val.toFixed(def.step >= 0.5 ? 1 : 2)}
                              {def.unit ?? ''}
                            </output>
                          </label>
                        );
                      })}
                    </div>
                  </>
                )}

                {tuneTab === 'layers' && (
                  <>
                    <div className="tune-head">
                      <strong>图层可见性 ({manifest?.parts.length ?? 0})</strong>
                      <button
                        type="button"
                        className="text"
                        onClick={() => {
                          if (!manifest) return;
                          const restored: ObsPartStateMap = {};
                          for (const pt of manifest.parts) restored[pt.id] = { visible: true, opacity: 1 };
                          setPartStates(restored);
                          setLayerSearch('');
                          showToast('已恢复全部图层', 1600);
                        }}
                      >
                        全部还原
                      </button>
                    </div>
                    <p className="aside-note">显隐与不透明度实时同步至录制与 OBS 透明源。</p>
                    <input
                      type="search"
                      className="layer-search"
                      value={layerSearch}
                      onChange={(e) => setLayerSearch(e.target.value)}
                      placeholder="搜索图层（如 白大褂 / 围裙 / 刘海）"
                    />
                    <div className="layer-list">
                      {groupedLayers.map((g, gi) => (
                        <details key={g.title} open={gi === 0 || Boolean(layerSearch.trim())}>
                          <summary>
                            {g.title}
                            <small>{g.items.length}</small>
                          </summary>
                          {g.items.map((pt) => {
                            const st = partStates[pt.id] ?? { visible: true, opacity: 1 };
                            const pctVal = st.visible ? Math.round(st.opacity * 100) : 0;
                            return (
                              <div key={pt.id} className={`layer-row scale${pctVal === 0 ? ' is-off' : ''}`}>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPartStates((prev) => ({
                                      ...prev,
                                      [pt.id]: {
                                        visible: !st.visible,
                                        opacity: st.opacity > 0 ? st.opacity : 1,
                                      },
                                    }))
                                  }
                                >
                                  <DeskIcon name={pctVal > 0 ? 'view' : 'obscure'} />
                                  <span>{pt.nameZh}</span>
                                </button>
                                <input
                                  type="range"
                                  min={0}
                                  max={100}
                                  value={pctVal}
                                  style={{ '--pct': `${pctVal}%` } as React.CSSProperties}
                                  onChange={(e) => {
                                    const n = Number(e.target.value);
                                    setPartStates((prev) => ({
                                      ...prev,
                                      [pt.id]: { visible: n > 0, opacity: n / 100 },
                                    }));
                                  }}
                                />
                                <output>{pctVal}%</output>
                              </div>
                            );
                          })}
                        </details>
                      ))}
                    </div>
                  </>
                )}

                {tuneTab === 'voice' && (
                  <>
                    <div className="tune-head">
                      <strong>麦克风口型</strong>
                    </div>
                    <div className="ctrl">
                      <span>音量驱动口型</span>
                      <button
                        type="button"
                        className="switch"
                        role="switch"
                        aria-checked={micActive}
                        onClick={() => void toggleMic()}
                      />
                    </div>
                    <div className="jawline">
                      <span>实时张口</span>
                      <meter min={0} max={1} value={liveJaw} />
                      <output>{Math.round(liveJaw * 100)}%</output>
                    </div>
                    <div className="tune-head" style={{ paddingTop: 10, borderTop: '1px solid var(--line)' }}>
                      <strong>本地朗读</strong>
                      <span>{ttsSpeaking ? '朗读中' : '本机音色'}</span>
                    </div>
                    <textarea
                      className="words-box"
                      rows={3}
                      maxLength={600}
                      value={ttsText}
                      onChange={(e) => setTtsText(e.target.value)}
                      placeholder="输入要朗读的文字，口型自动同步…"
                    />
                    <select
                      className="local-voice"
                      value={ttsVoiceIdx}
                      disabled={!ttsVoices.length || ttsSpeaking}
                      onChange={(e) => setTtsVoiceIdx(Number(e.target.value))}
                    >
                      {ttsVoices.length ? (
                        ttsVoices.map((v, i) => (
                          <option key={v.voiceURI} value={i}>
                            {v.name} · {v.lang}
                          </option>
                        ))
                      ) : (
                        <option value={0}>系统暂无可用离线音色</option>
                      )}
                    </select>
                    <label className="scale">
                      <span>语速</span>
                      <input
                        type="range"
                        min={0.6}
                        max={1.6}
                        step={0.05}
                        value={ttsRate}
                        style={{ '--pct': `${(ttsRate - 0.6) * 100}%` } as React.CSSProperties}
                        onChange={(e) => setTtsRate(Number(e.target.value))}
                      />
                      <output>{ttsRate.toFixed(2)}×</output>
                    </label>
                    <button
                      type="button"
                      className={`wide primary${ttsSpeaking ? ' active' : ''}`}
                      disabled={!ttsSpeaking && (!ttsVoices.length || !ttsText.trim())}
                      onClick={toggleTts}
                    >
                      {ttsSpeaking ? '停止朗读' : '开始朗读'}
                    </button>
                  </>
                )}
              </div>
            </section>
          ) : (
            <>
              <section className="card card-expressions">
                <h2>
                  <span className="motion-tabs" role="tablist">
                    {isV3 && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={perfTab === 'ai'}
                        onClick={() => setPerfTab('ai')}
                      >
                        <DeskIcon name="spark" />
                        AI 对话
                      </button>
                    )}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={perfTab === 'acts'}
                      onClick={() => setPerfTab('acts')}
                    >
                      <DeskIcon name="hand" />
                      动作
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={perfTab === 'looks'}
                      onClick={() => setPerfTab('looks')}
                    >
                      <DeskIcon name="face" />
                      表情
                    </button>
                  </span>
                  <button type="button" className="text" title="重置动作、表情与眼型 (R)" onClick={resetAllPerform}>
                    <DeskIcon name="undo" />
                    重置
                  </button>
                </h2>

                {isV3 && perfTab === 'ai' ? (
                  <div className="olv-panel">
                    <div className="olv-status-bar">
                      <span className={`olv-pill state-${olvSnap.connState}`}>
                        <b />
                        {olvSnap.connState === 'connected'
                          ? olvSnap.phase === 'speaking'
                            ? 'AI 正在说话'
                            : olvSnap.phase === 'thinking'
                              ? 'AI 思考中…'
                              : 'Open-LLM-VTuber 已连接'
                          : olvSnap.connState === 'connecting'
                            ? '正在连接后端…'
                            : olvSnap.connState === 'error'
                              ? '连接失败'
                              : '未连接 AI 后端'}
                      </span>
                      <div className="olv-status-actions">
                        <button
                          type="button"
                          className="text"
                          onClick={() => setOlvUrlOpen((v) => !v)}
                        >
                          地址
                        </button>
                        <button
                          type="button"
                          className={`olv-conn-btn${olvSnap.connState === 'connected' ? ' on' : ''}`}
                          onClick={() =>
                            olvSnap.connState === 'connected'
                              ? olvRef.current?.disconnect()
                              : olvRef.current?.connect(olvUrlDraft)
                          }
                        >
                          {olvSnap.connState === 'connected' ? '断开' : '连接'}
                        </button>
                      </div>
                    </div>

                    {olvUrlOpen && (
                      <div className="olv-url-row">
                        <input
                          type="text"
                          value={olvUrlDraft}
                          onChange={(e) => setOlvUrlDraft(e.target.value)}
                          placeholder="ws://127.0.0.1:12393/client-ws"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            olvRef.current?.disconnect();
                            olvRef.current?.connect(olvUrlDraft);
                            setOlvUrlOpen(false);
                          }}
                        >
                          重连
                        </button>
                      </div>
                    )}

                    <div className="olv-toolbar">
                      <select
                        aria-label="人设切换"
                        disabled={olvSnap.connState !== 'connected' || !olvSnap.configs.length}
                        value=""
                        onChange={(e) => {
                          if (e.target.value) olvRef.current?.switchConfig(e.target.value);
                        }}
                      >
                        <option value="">当前：{olvSnap.confName}</option>
                        {olvSnap.configs.map((c) => (
                          <option key={c.filename} value={c.filename}>
                            切换 → {c.label}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        title="让南小科主动自由说一句 (Neuro 模式)"
                        disabled={olvSnap.connState !== 'connected'}
                        onClick={() => olvRef.current?.sendProactiveSpeak()}
                      >
                        自由说
                      </button>
                      <button
                        type="button"
                        title="清空对话记忆"
                        disabled={olvSnap.connState !== 'connected'}
                        onClick={() => olvRef.current?.newConversation()}
                      >
                        新对话
                      </button>
                    </div>

                    <div className="olv-meta-row">
                      <div className="olv-tags">
                        {olvSnap.lastTags.length ? (
                          olvSnap.lastTags.map((t, i) => (
                            <span key={`${t}-${i}`} className="olv-tag">
                              {t}
                            </span>
                          ))
                        ) : (
                          <span className="olv-tag muted">等待情绪 / 动作标签…</span>
                        )}
                      </div>
                      <label className="olv-sub-toggle">
                        <input
                          type="checkbox"
                          checked={showSubtitle}
                          onChange={(e) => setShowSubtitle(e.target.checked)}
                        />
                        字幕
                      </label>
                    </div>

                    {olvSnap.errorText && <div className="olv-err">{olvSnap.errorText}</div>}

                    <div className="olv-feed" ref={olvFeedRef}>
                      {olvSnap.messages.length ? (
                        olvSnap.messages.map((m) => (
                          <div key={m.id} className={`olv-msg role-${m.role}`}>
                            <div className="olv-msg-head">
                              <strong>{m.name}</strong>
                              {m.tags && m.tags.length > 0 && (
                                <span className="olv-msg-tags">{m.tags.join(' · ')}</span>
                              )}
                            </div>
                            <p>{m.text}</p>
                          </div>
                        ))
                      ) : (
                        <div className="olv-empty">
                          输入对话或粘贴一段新闻口播稿，AI 会自动分析情绪、切换表情与动作并语音口型同步。
                        </div>
                      )}
                    </div>

                    <div className="olv-composer">
                      <textarea
                        rows={2}
                        value={olvInput}
                        disabled={olvSnap.connState !== 'connected'}
                        onChange={(e) => setOlvInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey) {
                            e.preventDefault();
                            if (olvRef.current?.sendText(olvInput)) {
                              setOlvInput('');
                            }
                          }
                        }}
                        placeholder={
                          olvSnap.connState === 'connected'
                            ? '和南小科聊天，或粘贴台词（Enter 发送）…'
                            : '请先启动 3.0 后端并点击「连接」…'
                        }
                      />
                      <div className="olv-compose-btns">
                        <button
                          type="button"
                          className={`olv-mic-btn${olvSnap.micRecording ? ' active' : ''}`}
                          disabled={olvSnap.connState !== 'connected'}
                          title="点击开始语音输入，再点结束发送给 ASR"
                          onClick={() => void olvRef.current?.toggleMicRecording()}
                        >
                          <DeskIcon name="mic" />
                          <span>{olvSnap.micRecording ? '说完发送' : '语音'}</span>
                        </button>
                        {(olvSnap.phase === 'speaking' || olvSnap.phase === 'thinking') && (
                          <button
                            type="button"
                            className="olv-stop-btn"
                            title="立即打断当前说话"
                            onClick={() => olvRef.current?.interrupt()}
                          >
                            <DeskIcon name="stop" />
                            <span>打断</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="primary olv-send-btn"
                          disabled={olvSnap.connState !== 'connected' || !olvInput.trim()}
                          onClick={() => {
                            if (olvRef.current?.sendText(olvInput)) {
                              setOlvInput('');
                            }
                          }}
                        >
                          <DeskIcon name="send" />
                          <span>发送</span>
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    {/* 2.7 Live Eye Mode 4-button switcher (works live during face tracking!) */}
                    <div className="eye-mode-bar">
                      <div className="eye-mode-label">
                        <span>眼睛切换</span>
                        <span>面捕通用</span>
                      </div>
                      <div className="segments">
                        {EYE_MODES.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            aria-pressed={(trackingConfig.eyeOverlayMode ?? 'normal') === opt.id}
                            onClick={() => updateTracking({ eyeOverlayMode: opt.id })}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {perfTab === 'acts' ? (
                      <div className="moves-grid">
                        {CUTE_MOTION_PRESETS.map((m) => {
                          const busy = activeMotionId === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              data-busy={busy ? 'true' : undefined}
                              style={busy ? ({ '--done': `${motionProgress}%` } as React.CSSProperties) : undefined}
                              title={`${m.nameZh}（${m.hotkey} · ${m.durationSec.toFixed(1)} 秒）`}
                              onClick={() => triggerMotion(m.id)}
                            >
                              <span>{m.nameZh}</span>
                              <kbd>{m.hotkey}</kbd>
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="looks-grid">
                        {EXPRESSION_PRESETS.map((preset, idx) => (
                          <button
                            key={preset.id}
                            type="button"
                            aria-pressed={activeExprId === preset.id}
                            title={`${preset.nameZh}（快捷键 ${idx + 1}）`}
                            onClick={() => selectExpression(preset.id)}
                          >
                            <img src={`./desk/looks/${preset.id}.webp`} alt="" draggable={false} />
                            <kbd>{idx + 1}</kbd>
                            <span>{EXPR_SHORT_LABELS[preset.id] ?? preset.nameZh}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    <div className="mouth-head">
                      <span>手动口型</span>
                      <span className="muted">
                        {camActive
                          ? micActive
                            ? '面捕 + 音量'
                            : '面捕控制中'
                          : phoneState === 'face'
                            ? '手机面捕中'
                            : micActive
                              ? '音量控制中'
                              : isV3 && olvSnap.phase === 'speaking'
                                ? 'AI 语音口型中'
                                : mode === 'demo'
                                  ? '演示中'
                                  : ''}
                      </span>
                    </div>
                    <div className="mouths-grid">
                      {VOWEL_PRESETS.map((v) => (
                        <button
                          key={v.id}
                          type="button"
                          disabled={liveMouthBusy}
                          aria-pressed={!liveMouthBusy && activeVowelId === v.id}
                          onClick={() => selectVowel(v)}
                        >
                          {v.label}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </section>

              <section className="card">
                <h2>
                  <DeskIcon name="export" />
                  录制与导出
                  {lastClip && (
                    <a
                      href={lastClip.url}
                      download={lastClip.name}
                      className="text"
                      style={{ textDecoration: 'none' }}
                    >
                      再次保存
                    </a>
                  )}
                </h2>
                <button
                  type="button"
                  className="outline wide"
                  disabled={!ready}
                  onClick={() => {
                    pendingSnapRef.current = true;
                  }}
                >
                  <DeskIcon name="snap" />
                  保存透明 PNG
                </button>
                <div className="selectbox">
                  <select
                    aria-label="录制格式"
                    disabled={recording}
                    value={recordFormat}
                    onChange={(e) => setRecordFormat(e.target.value as RecordFormatId)}
                  >
                    <option value="alpha">透明背景 · WebM（高清）</option>
                    <option value="alpha2k">透明背景 · WebM 2K 超清</option>
                    <option value="lite">透明背景 · WebM 轻量</option>
                    <option value="preview">当前底色 · MP4</option>
                    <option value="blue">蓝幕 · MP4</option>
                    <option value="pink">洋红幕 · MP4</option>
                    <option value="green">绿幕 · MP4</option>
                  </select>
                  <DeskIcon name="down" />
                </div>
                <div className="ctrl">
                  <span>
                    <DeskIcon name="audio" />
                    {isV3 && olvSnap.connState === 'connected' && !micActive ? '录入 AI 语音' : '录入麦克风声音'}
                  </span>
                  <button
                    type="button"
                    className="switch"
                    role="switch"
                    disabled={recording}
                    aria-checked={recordAudio}
                    onClick={() => setRecordAudio((v) => !v)}
                  />
                </div>
                <button
                  type="button"
                  className={`wide record${recording ? ' running' : ''}`}
                  disabled={!ready}
                  onClick={() => (recording ? stopRecording() : void startRecording())}
                >
                  <b />
                  <span>{recording ? '停止并保存' : '开始录制'}</span>
                </button>
                <div className="format-note">
                  {(() => {
                    const [rw, rh] = resolveRecordSize(ratio, recordFormat);
                    if (recordFormat === 'alpha') return `${rw} × ${rh} 原生高清透明`;
                    if (recordFormat === 'alpha2k') return `${rw} × ${rh} 2K 超清透明`;
                    if (recordFormat === 'lite') return `${rw} × ${rh} 轻量透明`;
                    if (recordFormat === 'preview') {
                      return bg === 'check'
                        ? '棋盘仅供预览，请换底色或选透明 WebM'
                        : `${rw} × ${rh} ${DESK_BG_NAMES[bg]}底色`;
                    }
                    return `${rw} × ${rh} ${DESK_BG_NAMES[recordFormat]}幕`;
                  })()}{' '}
                  · {recordAudio ? '含录音' : '无声'} · 最长 5 分钟
                </div>
              </section>
            </>
          )}
        </aside>
      </div>

      {/* Footer */}
      <footer>
        <button type="button" onClick={() => setModal('about')}>
          SUSTech 南小科 2.7 <span> / </span> Powered by LangCore
        </button>
        <span>
          <DeskIcon name="lock" />
          本机离线处理 · 预览底色不进入透明源
        </span>
        <button type="button" onClick={() => setModal('keys')}>
          <DeskIcon name="keys" />
          快捷键
        </button>
      </footer>

      {/* Modal Dialog */}
      {modal && (
        <div
          className="modal-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setModal(null);
          }}
        >
          <div className="modal-box" role="dialog" aria-modal="true">
            <div className="modal-head">
              <h2>
                {modal === 'help'
                  ? '使用说明 · 南小科 2.7'
                  : modal === 'about'
                    ? '关于南小科 2.7 工作室'
                    : modal === 'keys'
                      ? '快捷键一览'
                      : '复制 OBS 透明源链接'}
              </h2>
              <button type="button" className="icon-button" aria-label="关闭" onClick={() => setModal(null)}>
                <DeskIcon name="close" />
              </button>
            </div>
            <div className="modal-body">
              {modal === 'help' && (
                <>
                  <h3>面捕与实时眼型切换</h3>
                  <p>
                    点击左侧「开启面捕」即可用本地 MediaPipe 进行离线面捕，看向镜头放松后点击「校准」可同步归零头部、距离、眉位与撇嘴基准。右侧「眼睛切换」支持面捕期间一键切换 正常 / 星星眼 / 闭眼 / &gt; &lt; 眼，不打断真实眉毛和说话口型。
                  </p>
                  <h3>一键换装与手臂角度</h3>
                  <p>
                    按 <b>A</b> 或切换左侧「白大褂」开关可一键脱/穿外套；拖动「手臂角度」滑杆可调整小科双臂初始微微背后或自然张开（双击归零）。
                  </p>
                  <h3>OBS 透明直出</h3>
                  <p>
                    点击顶栏「复制 OBS 链接」，在 OBS 添加「浏览器」来源并粘贴 <code>{obsUrl}</code>，宽高填写 <b>{dims[0]} × {dims[1]}</b>，60 FPS，留空 CSS 即可透明直出。
                  </p>
                </>
              )}
              {modal === 'about' && (
                <>
                  <p>
                    <b>SUSTech 南小科 · 直播工作室 2.7</b>
                  </p>
                  <p>57 层 0° 严格正脸对称精细拆件，支持脱/穿白大褂、固定腰带+独立蝴蝶结物理、整体胸部物理、3D 球面协同转头与统一珊瑚粉口型。</p>
                  <p>基于 LangCore Live2D Studio 渲染内核与本地 MediaPipe，所有计算均在本机完成，无需联网。</p>
                </>
              )}
              {modal === 'keys' && (
                <dl>
                  <dt>1 – 8</dt>
                  <dd>切换 8 种表情（按住 Shift 临时触发）</dd>
                  <dt>Q / E / U / I</dt>
                  <dd>点头回应 / 歪头卖萌 / 鼓腮摇头 / 打瞌睡</dd>
                  <dt>J / K / O / B</dt>
                  <dd>元气打招呼 / 思考恍然 / 鞠躬致谢 / 开心晃悠</dd>
                  <dt>A</dt>
                  <dd>一键脱 / 穿白大褂</dd>
                  <dt>R / 0</dt>
                  <dd>重置表情与眼型 / 构图复位至半身</dd>
                  <dt>T / F / W / P</dt>
                  <dd>模型调校 / 专注预览 / 网格线框 / 保存透明 PNG</dd>
                </dl>
              )}
              {modal === 'copyFallback' && (
                <>
                  <p>系统未开放剪贴板，请复制下方地址粘贴到 OBS 浏览器源：</p>
                  <input
                    type="text"
                    readOnly
                    value={obsUrl}
                    style={{ width: '100%', padding: 10, borderRadius: 8, border: '1px solid var(--line)' }}
                    onFocus={(e) => e.currentTarget.select()}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {toastMsg && (
        <div className="toast" role="status">
          {toastMsg}
        </div>
      )}
    </div>
  );
};

export default DeskStudio;
