/**
 * Built-in pure-canvas WebGL2 video recorder (no OBS required).
 * Captures the Live2D stage cleanly without surrounding UI panels, supporting:
 * - True alpha transparent WebM (VP9) for direct overlay in PR / AE / DaVinci / Jianying
 * - Pure chroma green (#00b140) or current stage backdrop (prefers MP4 H.264 when supported)
 * - Optional synchronized microphone audio capture
 */

export type VideoRecordBackdrop = 'transparent' | 'chroma' | 'current';

export interface VideoRecordStartOptions {
  mainCanvas: HTMLCanvasElement;
  backdrop: VideoRecordBackdrop;
  includeMic: boolean;
  /** Optional solid hex color for 'current' backdrop mode (e.g. '#111622' or MD3 color). */
  solidColor?: string;
  /** Optional background image URL for 'current' backdrop mode. */
  backgroundImageUrl?: string | null;
  /** Optional callback to draw guest actor canvases behind/in-front of main character. */
  getGuestCanvases?: () => { back: HTMLCanvasElement[]; front: HTMLCanvasElement[] };
  fps?: number;
  videoBitsPerSecond?: number;
  filenamePrefix?: string;
}

export interface VideoRecordResult {
  filename: string;
  sizeBytes: number;
  durationSec: number;
  mimeType: string;
  hasAudio: boolean;
}

function chooseMimeType(backdrop: VideoRecordBackdrop, hasAudio: boolean): { mimeType: string; ext: string } {
  const isTransparent = backdrop === 'transparent';
  const candidates: Array<{ mime: string; ext: string }> = isTransparent
    ? [
        // VP9 in WebM preserves the alpha channel cleanly across Chromium browsers
        { mime: hasAudio ? 'video/webm;codecs=vp9,opus' : 'video/webm;codecs=vp9', ext: 'webm' },
        { mime: hasAudio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8', ext: 'webm' },
        { mime: 'video/webm', ext: 'webm' },
      ]
    : [
        // For opaque chroma/stage video, prefer MP4 (H.264) when supported for universal Jianying/PR import
        { mime: hasAudio ? 'video/mp4;codecs=avc1.42E01E,mp4a.40.2' : 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
        { mime: hasAudio ? 'video/mp4;codecs=avc1,mp4a.40.2' : 'video/mp4;codecs=avc1', ext: 'mp4' },
        { mime: 'video/mp4', ext: 'mp4' },
        { mime: hasAudio ? 'video/webm;codecs=vp9,opus' : 'video/webm;codecs=vp9', ext: 'webm' },
        { mime: hasAudio ? 'video/webm;codecs=vp8,opus' : 'video/webm;codecs=vp8', ext: 'webm' },
        { mime: 'video/webm', ext: 'webm' },
      ];

  if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
    for (const c of candidates) {
      if (MediaRecorder.isTypeSupported(c.mime)) {
        return { mimeType: c.mime, ext: c.ext };
      }
    }
  }
  return { mimeType: '', ext: 'webm' };
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function formatTimestamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

export class StageVideoRecorder {
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private rafId = 0;
  private micStream: MediaStream | null = null;
  private canvasStream: MediaStream | null = null;
  private startedAt = 0;
  private ext = 'webm';
  private mimeType = 'video/webm';
  private filenamePrefix = 'live2d';
  private backdrop: VideoRecordBackdrop = 'transparent';
  private hasAudio = false;
  private stopResolver: ((res: VideoRecordResult) => void) | null = null;
  private stopRejecter: ((err: Error) => void) | null = null;

  public isRecording(): boolean {
    return this.recorder !== null && this.recorder.state !== 'inactive';
  }

  public async start(options: VideoRecordStartOptions): Promise<{ hasAudio: boolean; micFallback: boolean }> {
    if (this.isRecording()) {
      throw new Error('Recording is already in progress');
    }
    if (typeof MediaRecorder === 'undefined') {
      throw new Error('当前浏览器不支持 MediaRecorder 录屏');
    }

    const {
      mainCanvas,
      backdrop,
      includeMic,
      solidColor,
      backgroundImageUrl,
      getGuestCanvases,
      fps = 60,
      videoBitsPerSecond = 10_000_000,
      filenamePrefix = 'live2d',
    } = options;

    this.backdrop = backdrop;
    this.filenamePrefix = filenamePrefix;
    this.chunks = [];

    // 1. Optional microphone capture (graceful fallback if unavailable/denied)
    let micFallback = false;
    this.micStream = null;
    if (includeMic && navigator.mediaDevices?.getUserMedia) {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
          video: false,
        });
      } catch {
        micFallback = true;
        this.micStream = null;
      }
    } else if (includeMic) {
      micFallback = true;
    }

    const hasAudio = Boolean(this.micStream && this.micStream.getAudioTracks().length > 0);
    this.hasAudio = hasAudio;

    // 2. Prepare compositing offscreen 2D canvas (exact same resolution as Live2D WebGL2 canvas)
    const width = Math.max(2, mainCanvas.width & ~1); // ensure even dimensions for H.264/VP9 encoders
    const height = Math.max(2, mainCanvas.height & ~1);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = width;
    outCanvas.height = height;
    const ctx = outCanvas.getContext('2d', { alpha: backdrop === 'transparent' });
    if (!ctx) {
      this.cleanupStreams();
      throw new Error('无法创建录制画布上下文');
    }

    const bgImg =
      backdrop === 'current' && backgroundImageUrl ? await loadImage(backgroundImageUrl) : null;

    const fillColor =
      backdrop === 'chroma'
        ? '#00b140'
        : backdrop === 'current'
        ? solidColor ?? '#f6f8fc'
        : null;

    const drawFrame = () => {
      if (backdrop === 'transparent') {
        ctx.clearRect(0, 0, width, height);
      } else {
        ctx.fillStyle = fillColor ?? '#f6f8fc';
        ctx.fillRect(0, 0, width, height);
        if (bgImg && bgImg.width > 0 && bgImg.height > 0) {
          const scale = Math.max(width / bgImg.width, height / bgImg.height);
          const dw = bgImg.width * scale;
          const dh = bgImg.height * scale;
          ctx.drawImage(bgImg, (width - dw) / 2, (height - dh) / 2, dw, dh);
        }
      }

      const guests = getGuestCanvases?.();
      if (guests) {
        for (const g of guests.back) {
          if (g.width > 0 && g.height > 0) ctx.drawImage(g, 0, 0, width, height);
        }
      }
      ctx.drawImage(mainCanvas, 0, 0, width, height);
      if (guests) {
        for (const g of guests.front) {
          if (g.width > 0 && g.height > 0) ctx.drawImage(g, 0, 0, width, height);
        }
      }
    };

    // Draw first frame immediately before captureStream so frame 0 is never blank
    drawFrame();
    const tick = () => {
      drawFrame();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);

    // 3. Combine video + optional mic audio tracks
    this.canvasStream = outCanvas.captureStream(fps);
    const tracks: MediaStreamTrack[] = [...this.canvasStream.getVideoTracks()];
    if (this.micStream) {
      tracks.push(...this.micStream.getAudioTracks());
    }
    const combined = new MediaStream(tracks);

    const chosen = chooseMimeType(backdrop, hasAudio);
    this.mimeType = chosen.mimeType || 'video/webm';
    this.ext = chosen.ext;

    const recOptions: MediaRecorderOptions = {
      videoBitsPerSecond,
      ...(hasAudio ? { audioBitsPerSecond: 192_000 } : {}),
      ...(chosen.mimeType ? { mimeType: chosen.mimeType } : {}),
    };

    const recorder = new MediaRecorder(combined, recOptions);
    this.recorder = recorder;
    this.startedAt = performance.now();

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    recorder.onerror = () => {
      const rej = this.stopRejecter;
      this.cleanupAll();
      rej?.(new Error('视频录制发生异常'));
    };

    recorder.onstop = () => {
      const durationSec = Math.max(0.1, (performance.now() - this.startedAt) / 1000);
      const blob = new Blob(this.chunks, { type: this.mimeType });
      const tag =
        this.backdrop === 'transparent'
          ? 'transparent'
          : this.backdrop === 'chroma'
          ? 'greenscreen'
          : 'stage';
      const filename = `${this.filenamePrefix}-${tag}-${formatTimestamp()}.${this.ext}`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);

      const res: VideoRecordResult = {
        filename,
        sizeBytes: blob.size,
        durationSec,
        mimeType: this.mimeType,
        hasAudio: this.hasAudio,
      };
      const resolve = this.stopResolver;
      this.cleanupAll();
      resolve?.(res);
    };

    recorder.start(250);
    return { hasAudio, micFallback };
  }

  public stop(): Promise<VideoRecordResult> {
    if (!this.recorder || this.recorder.state === 'inactive') {
      return Promise.reject(new Error('当前未在录制'));
    }
    return new Promise<VideoRecordResult>((resolve, reject) => {
      this.stopResolver = resolve;
      this.stopRejecter = reject;
      try {
        this.recorder!.stop();
      } catch (err) {
        this.cleanupAll();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public cancel(): void {
    if (this.recorder && this.recorder.state !== 'inactive') {
      this.recorder.onstop = null;
      this.recorder.onerror = null;
      try {
        this.recorder.stop();
      } catch {
        // ignore
      }
    }
    this.cleanupAll();
  }

  private cleanupStreams(): void {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.canvasStream) {
      for (const t of this.canvasStream.getTracks()) t.stop();
      this.canvasStream = null;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
  }

  private cleanupAll(): void {
    this.cleanupStreams();
    this.recorder = null;
    this.chunks = [];
    this.stopResolver = null;
    this.stopRejecter = null;
  }
}
