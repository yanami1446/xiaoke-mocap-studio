import React from 'react';

const GLYPHS = {
  stop: 'M5 5h14v14H5z',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM9 9a3 3 0 1 1 5.1 2.15C12.4 12.4 12 12.5 12 14m0 3h.01',
  link: 'M10 13a5 5 0 0 0 7 .1l3-3a5 5 0 0 0-7-7l-1.6 1.6m2.6 6.3a5 5 0 0 0-7-.1l-3 3a5 5 0 0 0 7 7l1.6-1.6',
  scan: 'M3 8V5q0-2 2-2h3m8 0h3q2 0 2 2v3M3 16v3q0 2 2 2h3m8 0h3q2 0 2-2v-3M8 9v1m8-1v1m-7 4q3 3 6 0',
  camera: 'M2 7q0-2 2-2h10q2 0 2 2v10q0 2-2 2H4q-2 0-2-2zM16 10l6-4v12l-6-4',
  mic: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 11v1a7 7 0 1 0 14 0v-1m-7 8v3',
  mirror: 'M9 4v16l-7-4V8zM15 4v16l7-4V8zM12 2v1m0 4v1m0 4v1m0 4v1m0 4v.1',
  frame: 'M3 8V4q0-1 1-1h4m8 0h4q1 0 1 1v4M3 16v4q0 1 1 1h4m8 0h4q1 0 1-1v-4M8 8h8v8H8z',
  recenter: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M2 12h4m12 0h4M12 2v4m0 12v4M14 12a2 2 0 1 0-4 0 2 2 0 1 0 4 0',
  full: 'M5 6V3h3m8 0h3v3M5 18v3h3m8 0h3v-3M13.7 6a1.7 1.7 0 1 1-3.4 0 1.7 1.7 0 1 1 3.4 0M8.4 13l1-3q.3-1 2.6-1t2.6 1l1 3M10.5 11l-.6 8m3.6-8 .6 8',
  half: 'M4 7V4h3m10 0h3v3M4 17v3h3m10 0h3v-3M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0M6.5 17q.5-3.8 5.5-3.8t5.5 3.8',
  near: 'M3 7V4h3m12 0h3v3M3 17v3h3m12 0h3v-3M18 11a6 6 0 1 1-12 0 6 6 0 1 1 12 0M10 10h.1m3.8 0h.1m-3.5 3q1.5 1.3 3 0M7 20q5-3 10 0',
  minus: 'M5 12h14',
  plus: 'M5 12h14M12 5v14',
  hand: 'M8 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v6a8 8 0 0 1-14 5l-4-6q1.2-2.3 3-.8L8 15z',
  vertical: 'M5 3h14v18H5z',
  horizontal: 'M2.5 5.8h19v12.4h-19z',
  square: 'M4 4h16v16H4z',
  expand: 'M3 9V3h6M3 15v6h6M15 3h6v6m0 6v6h-6',
  shrink: 'M3 9h6V3M3 15h6v6M15 3v6h6m0 6h-6v6',
  face: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M8.5 9.5v1m7-1v1m-7 4q3.5 3.5 7 0',
  undo: 'M3 4v6h6M3 10a9 9 0 1 1 .9 6.5',
  export: 'M12 2v13m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4',
  snap: 'M2 8q0-2 2-2h3l2-3h6l2 3h3q2 0 2 2v10q0 2-2 2H4q-2 0-2-2zM16 13a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  audio: 'M3 10v4m4-8v12m5-15v18m5-14v10m4-7v4',
  down: 'M6 9l6 6 6-6',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 1 1 8 0v3m-4 4v3',
  tune: 'M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M10 6a2 2 0 11-4 0 2 2 0 014 0m8 6a2 2 0 11-4 0 2 2 0 014 0m-6 6a2 2 0 11-4 0 2 2 0 014 0',
  back: 'M20 12H4m7-7-7 7 7 7',
  view: 'M2 12Q12-4 22 12Q12 28 2 12ZM15 12a3 3 0 11-6 0 3 3 0 016 0',
  obscure: 'M3 3l18 18M9 5c5-2 10 2 13 7l-3 4m-4 2c-4 2-9 0-13-6l3-4',
  keys: 'M2 5h20v14H2zM5 9h.1M8.5 9h.1m3.4 0h.1m3.4 0h.1m3.4 0h.1M5 12h.1m3.4 0h.1m3.4 0h.1m3.4 0h.1m3.4 0h.1M8 15h8',
  close: 'M5 5l14 14m0-14L5 19',
  coat: 'M8 4l4 3 4-3 4 3-2 4-2-1v10H8V10l-2 1-2-4 4-3z',
  spark: 'M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z',
  send: 'M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z',
} as const;

export type DeskIconName = keyof typeof GLYPHS;

export const DeskIcon: React.FC<{ name: DeskIconName }> = ({ name }) => (
  <i data-ico={name} aria-hidden="true">
    <svg
      viewBox="0 0 24 24"
      width="100%"
      height="100%"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'full' || name === 'half' || name === 'near' ? 1.4 : 1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={GLYPHS[name]} />
    </svg>
  </i>
);

export const BrandMark: React.FC = () => (
  <svg viewBox="0 0 44 44" aria-hidden="true">
    <rect width="44" height="44" rx="14" fill="#113d3f" />
    <path
      d="M10.5 30.5v-12c0-3.8 4.7-5.6 7.1-2.7l10.2 12.1c1.9 2.3 5.7 1 5.7-2v-13"
      stroke="white"
      strokeWidth="4.1"
      strokeLinecap="round"
      fill="none"
    />
    <path
      d="M19.7 9.1c-1.2 5.2 2.4 3.6 4.5 1.7 2.4-2.2 4.9.4 2.3 4.9"
      fill="none"
      stroke="#ffac5f"
      strokeWidth="3.3"
      strokeLinecap="round"
    />
  </svg>
);
