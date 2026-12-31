/**
 * Local WebM finalization for Chromium's live MediaRecorder output (ported from Xiaoke 1.4).
 * Rewrites Segment duration & Cues metadata so transparent VP9+alpha WebM clips seek cleanly
 * in Premiere, DaVinci Resolve, CapCut/JianYing, and browsers.
 */
export interface WebMStats {
  count?: number;
  gap?: number;
  videoEnd?: number;
  audioEnd?: number;
}

export async function finishWebM(blob: Blob, stats: WebMStats = {}): Promise<Blob> {
  const INFO = 0x1549a966;
  const TRACKS = 0x1654ae6b;
  const CLUSTER = 0x1f43b675;
  const CUES = 0x1c53bb6b;
  const n = blob.size;
  if (n < 160 || n >= 0x7fffffff) return blob;

  const u = (num: number, width: number): Uint8Array => {
    const b = new Uint8Array(width);
    let cur = num;
    for (let i = width - 1; i >= 0; i--) {
      b[i] = cur % 256;
      cur = Math.floor(cur / 256);
    }
    return b;
  };
  const raw = (id: number): Uint8Array => u(id, Math.ceil(Math.log2(id + 1) / 8));
  const len = (v: number): Uint8Array => {
    let w = 1;
    while (v >= 2 ** (7 * w) - 1) w++;
    return u(2 ** (7 * w) + v, w);
  };
  const join = (...args: Uint8Array[]): Uint8Array => {
    const size = args.reduce((acc, t) => acc + t.length, 0);
    const z = new Uint8Array(size);
    let p = 0;
    for (const a of args) {
      z.set(a, p);
      p += a.length;
    }
    return z;
  };
  const tag = (id: number, ...body: Uint8Array[]): Uint8Array => {
    const data = join(...body);
    return join(raw(id), len(data.length), data);
  };
  const seek = (id: number, pos: number): Uint8Array =>
    tag(0x4dbb, tag(0x53ab, raw(id)), tag(0x53ac, u(pos, 4)));
  const seekHead = (a: number, b: number, c: number): Uint8Array =>
    tag(0x114d9b74, seek(INFO, a), seek(TRACKS, b), seek(CUES, c));

  let base = -1;
  let cache = new Uint8Array();

  interface EbmlHead {
    id: number;
    size: number;
    start: number;
    end: number;
    offset: number;
  }

  async function head(p: number): Promise<EbmlHead> {
    if (p < base || p + 17 > base + cache.length) {
      base = p;
      cache = new Uint8Array(await blob.slice(p, p + 131072).arrayBuffer());
    }
    if (p >= n || p < 0) throw new Error('EOF');
    let s = p - base;
    function next(): number {
      if (s >= cache.length) throw new Error('EOF');
      return cache[s++];
    }
    function vint(isId: boolean): number {
      let v = next();
      let flag = 128;
      let k = 1;
      if (v === 0) throw new Error('Invalid VINT');
      while (!(v & flag)) {
        flag >>= 1;
        k++;
      }
      if (isId && k > 4) throw new Error('Invalid ID');
      if (!isId) v -= flag;
      let unknown = !isId && v === flag - 1;
      for (let i = 1; i < k; i++) {
        const x = next();
        v = v * 256 + x;
        unknown = unknown && x === 255;
      }
      return unknown ? -1 : v;
    }
    const id = vint(true);
    const size = vint(false);
    const start = s + base;
    const end = size < 0 ? n : start + size;
    if (start <= p || end > n) throw new Error('Invalid length');
    return { id, size, start, end, offset: p };
  }

  function uint(h: EbmlHead): number {
    if (h.size < 1 || h.size > 6 || h.end > base + cache.length) throw new Error('Invalid integer');
    let v = 0;
    for (let k = h.start; k < h.end; k++) v = v * 256 + cache[k - base];
    return v;
  }

  try {
    const header = await head(0);
    const segment = await head(header.end);
    if (header.id !== 0x1a45dfa3 || segment.id !== 0x18538067 || segment.size >= 0) return blob;
    const info = await head(segment.start);
    const tracks = await head(info.end);
    if (info.id !== INFO || tracks.id !== TRACKS || info.size > 30000 || tracks.size > 30000) return blob;

    let ms = 1000000;
    for (let p = info.start; p < info.end; ) {
      const h = await head(p);
      if (h.id === 0x4489 || h.id === 0xbf) return blob;
      if (h.id === 0x2ad7b1) ms = uint(h);
      p = h.end;
    }
    if (ms !== 1000000) return blob;

    let videoTrack = 0;
    for (let p = tracks.start; p < tracks.end; ) {
      const row = await head(p);
      let number = 0;
      let type = 0;
      if (row.id === 0xae) {
        for (let q = row.start; q < row.end; ) {
          const h = await head(q);
          if (h.id === 0xd7) number = uint(h);
          if (h.id === 0x83) type = uint(h);
          q = h.end;
        }
      }
      if (type === 1) videoTrack = number;
      p = row.end;
    }
    if (!videoTrack || videoTrack > 126) return blob;

    let count = 0;
    let previous = -1;
    let gap = 0;
    const cueList: Array<{ time: number; pos: number; relative: number }> = [];
    const clusters: EbmlHead[] = [];
    let cluster: EbmlHead | null = null;
    let clusterTime: number | null = null;
    let videoEnd = 0;
    let audioEnd = 0;

    for (let p = tracks.end; p < n; ) {
      const h = await head(p);
      if (h.id === CLUSTER) {
        clusters.push(h);
        cluster = h;
        clusterTime = null;
        p = h.start;
        continue;
      }
      if (!cluster || h.size < 0) return blob;
      if (h.id === 0xe7) {
        clusterTime = uint(h);
      } else if (h.id === 0xa3 || h.id === 0xa0) {
        let block = h;
        let key = h.id === 0xa0;
        if (key) {
          for (let s = h.start; s < h.end; ) {
            const sub = await head(s);
            if (sub.id === 0xa1) block = sub;
            if (sub.id === 0xfb) key = false;
            s = sub.end;
          }
          if (block === h) return blob;
          block = await head(block.offset);
        }
        const k = block.start - base;
        if (clusterTime === null || block.size < 4 || !(cache[k] & 128)) return blob;
        const track = cache[k] & 127;
        const rel = (cache[k + 1] << 8) | cache[k + 2];
        const ts = clusterTime + (rel > 32767 ? rel - 65536 : rel);
        if (track === videoTrack) {
          if (previous >= 0) gap = Math.max(gap, ts - previous);
          previous = ts;
          count++;
          videoEnd = Math.max(videoEnd, ts + 1000 / 30);
          if (h.id === 0xa3) key = !!(cache[k + 3] & 128);
          if (key && ts >= 0 && (!cueList.length || ts > cueList[cueList.length - 1].time)) {
            cueList.push({ time: ts, pos: cluster.offset - tracks.end, relative: p - cluster.start });
          }
        } else {
          audioEnd = Math.max(audioEnd, ts + 60);
        }
      } else if (h.id !== 0xec && h.id !== 0xa7 && h.id !== 0xab) {
        return blob;
      }
      p = h.end;
    }

    Object.assign(stats, { count, gap, videoEnd, audioEnd });
    if (!videoEnd || !cueList.length) return blob;

    const duration = new Uint8Array(8);
    new DataView(duration.buffer).setFloat64(0, Math.max(videoEnd, audioEnd), false);
    const infoNew = tag(
      INFO,
      new Uint8Array(await blob.slice(info.start, info.end).arrayBuffer()),
      tag(0x4489, duration)
    );
    const is = seekHead(0, 0, 0).length;
    const tsPos = is + infoNew.length;
    const cs = tsPos + tracks.end - tracks.offset;
    const points = cueList.map((q) =>
      tag(
        0xbb,
        tag(0xb3, u(q.time, 4)),
        tag(0xb7, tag(0xf7, u(videoTrack, 1)), tag(0xf1, u(cs + q.pos, 4)), tag(0xf0, u(q.relative, 4)))
      )
    );
    if (points.length > 20000) return blob;

    const cues = tag(CUES, ...points);
    const indexPos = tsPos + n - tracks.offset;
    const start = join(raw(0x18538067), len(indexPos + cues.length), seekHead(is, tsPos, indexPos), infoNew);

    const parts: BlobPart[] = [blob.slice(0, segment.offset), start as unknown as BlobPart];
    let from = tracks.offset;
    for (let i = 0; i < clusters.length; i++) {
      const h = clusters[i];
      const end = clusters[i + 1]?.offset ?? n;
      if (h.size >= 0) {
        if (h.end !== end) return blob;
        continue;
      }
      if (h.start - h.offset !== 12 || end <= h.start) return blob;
      parts.push(
        blob.slice(from, h.offset + 4),
        join(new Uint8Array([1, 0, 0, 0]), u(end - h.start, 4)) as unknown as BlobPart
      );
      from = h.start;
    }
    parts.push(blob.slice(from), cues as unknown as BlobPart);
    return new Blob(parts, { type: 'video/webm' });
  } catch {
    return blob;
  }
}
