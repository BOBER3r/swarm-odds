export type RGB = [number, number, number];

const hex = (h: string): RGB => [
  parseInt(h.slice(1, 3), 16) / 255,
  parseInt(h.slice(3, 5), 16) / 255,
  parseInt(h.slice(5, 7), 16) / 255,
];

export const PERSONAS: { id: string; label: string; short: string; css: string; rgb: RGB }[] = [
  { id: 'base_rate', label: 'Base-Rate Statistician', short: 'BASE RATE', css: '#4ca8ff' },
  { id: 'news_hound', label: 'News Hound', short: 'NEWS HOUND', css: '#ffd23f' },
  { id: 'contrarian', label: 'Contrarian', short: 'CONTRARIAN', css: '#ff7a1a' },
  { id: 'quant', label: 'Market Quant', short: 'QUANT', css: '#2ee6c5' },
  { id: 'domain', label: 'Domain Expert', short: 'DOMAIN', css: '#a680ff' },
  { id: 'skeptic', label: 'Resolution Lawyer', short: 'LAWYER', css: '#ff7ad1' },
  { id: 'superforecaster', label: 'Superforecaster', short: 'SUPERFCST', css: '#f4f1e6' },
].map((p) => ({ ...p, rgb: hex(p.css) }));

const personaIndex = new Map(PERSONAS.map((p, i) => [p.id, i]));
export const personaIdx = (id: string | undefined): number => personaIndex.get(id ?? '') ?? 6;

export const CSS = {
  bg: '#04050a',
  ink: '#ecebe4',
  up: '#c8ff2e', // swarm > market  (YES underpriced)
  down: '#ff3355', // swarm < market (NO underpriced)
  fair: '#8f93a3',
};
export const COL = {
  ink: hex(CSS.ink),
  up: hex(CSS.up),
  down: hex(CSS.down),
  fair: hex(CSS.fair),
  core: hex('#dfe8ff'),
  challenge: hex('#ff4a3d'),
  question: hex('#fff2a8'),
  agree: hex('#7dffb0'),
};

export const edgeCss = (edge: number, thr = 0.03) => (edge > thr ? CSS.up : edge < -thr ? CSS.down : CSS.fair);
export const edgeRgb = (edge: number, thr = 0.03): RGB => (edge > thr ? COL.up : edge < -thr ? COL.down : COL.fair);
export const kindRgb = (k: string): RGB => (k === 'challenge' ? COL.challenge : k === 'agree' ? COL.agree : COL.question);
export const kindCss = (k: string) => (k === 'challenge' ? '#ff4a3d' : k === 'agree' ? '#7dffb0' : '#fff2a8');
