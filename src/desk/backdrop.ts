export type DeskBgId = 'mint' | 'peach' | 'slate' | 'check' | 'blue' | 'pink' | 'green';

export const DESK_BG_NAMES: Record<Exclude<DeskBgId, 'check'>, string> = {
  mint: '薄荷',
  peach: '杏橙',
  slate: '深海',
  blue: '纯蓝',
  pink: '洋红',
  green: '绿色',
};

const SOLID_BG: Partial<Record<DeskBgId, string>> = {
  blue: '#0000ff',
  pink: '#ff00ff',
  green: '#00ff00',
};

let cachedKey = '';
let cachedCanvas: HTMLCanvasElement | null = null;

/**
 * Exact painted gradient / chroma backdrop from Xiaoke 1.4.
 * Used only for preview & opaque MP4 recording — OBS & transparent PNG/WebM never include it.
 */
export function renderDeskBackdrop(bg: Exclude<DeskBgId, 'check'>, w: number, h: number): HTMLCanvasElement {
  const key = `${bg}-${w}x${h}`;
  if (key === cachedKey && cachedCanvas) return cachedCanvas;

  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d', { alpha: false })!;

  const wash = (deg: number, colors: [string, string, string], middle: number, first = 0) => {
    const r = (deg * Math.PI) / 180;
    const x = Math.sin(r);
    const y = -Math.cos(r);
    const dist = (Math.abs(x * w) + Math.abs(y * h)) / 2;
    const lin = g.createLinearGradient(w / 2 - x * dist, h / 2 - y * dist, w / 2 + x * dist, h / 2 + y * dist);
    [first, middle, 1].forEach((stop, i) => lin.addColorStop(stop, colors[i]));
    g.fillStyle = lin;
    g.fillRect(0, 0, w, h);
  };

  const light = (x: number, y: number, rx: number, ry: number, start: string, end: string) => {
    g.save();
    g.translate(w * x, h * y);
    g.scale(w * rx, h * ry);
    const grad = g.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, start);
    grad.addColorStop(1, end);
    g.fillStyle = grad;
    g.fillRect(-3, -3, 6, 6);
    g.restore();
  };

  const solidColor = SOLID_BG[bg];
  if (solidColor) {
    g.fillStyle = solidColor;
    g.fillRect(0, 0, w, h);
  } else {
    if (bg === 'mint') {
      wash(153, ['#d2ece5', '#e6f3e9', '#b1dbd4'], 0.46, 0.03);
      light(0.54, 0.42, 0.648, 0.513, '#ffffffc7', '#ffffff00');
    } else if (bg === 'peach') {
      wash(160, ['#fbd9c8', '#ffe8d7', '#eebea8'], 0.5);
      light(0.52, 0.39, 0.552, 0.647, '#fffbeb', '#fffbeb00');
    } else {
      light(0.54, 0.38, 0.626, 0.719, '#3e5b68', '#19333e');
    }
    g.lineWidth = Math.min(w, h) / 475;
    g.globalAlpha = bg === 'slate' ? 0.16 : 1;
    const rings: Array<[number, number, number, number, number, string]> = [
      [0.5, 0.505, 0.65, 0.295, -33, '#fff9'],
      [0.475, 0.52, 0.705, 0.27, -42, '#fffb'],
    ];
    for (const [x, y, rx, ry, a, color] of rings) {
      g.beginPath();
      g.ellipse(w * x, h * y, w * rx, h * ry, (a * Math.PI) / 180, 0, Math.PI * 2);
      g.strokeStyle = color;
      g.stroke();
    }
  }

  cachedKey = key;
  cachedCanvas = c;
  return c;
}
