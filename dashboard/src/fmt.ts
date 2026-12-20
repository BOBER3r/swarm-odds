export const pct = (p: number) => Math.round(p * 100) + '%';
export const pct0 = (p: number) => String(Math.round(p * 100));
export const pts = (e: number) => (e >= 0 ? '+' : '−') + Math.abs(e * 100).toFixed(1);
export const int = (n: number) => Math.round(n).toLocaleString('en-US');
export function compact(n: number) {
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 1 : 2) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'k';
  return String(Math.round(n));
}
/** headline money: $0.071, $1.24 */
export function usdShort(v: number) {
  if (v >= 1) return '$' + v.toFixed(2);
  if (v >= 0.1) return '$' + v.toFixed(2);
  if (v >= 0.01) return '$' + v.toFixed(3);
  return '$' + v.toFixed(4);
}
export function dur(ms: number) {
  const s = Math.round(ms / 1000);
  return s >= 120 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s} s`;
}
export function clip(s: string, n: number) {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}
export function modelShort(m: string | undefined) {
  if (!m) return '';
  const base = m.split('/').pop()!;
  const parts = base.split('-');
  // keep family + version + tier, drop build tags after them (dates, variants)
  return parts.slice(0, 3).join('-');
}
export function volShort(v: number) {
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(1) + 'M';
  if (v >= 1e3) return '$' + Math.round(v / 1e3) + 'k';
  return '$' + Math.round(v);
}
export function dateShort(iso: string | undefined) {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(+d)) return '';
  return d.getUTCDate() + ' ' + ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getUTCMonth()];
}
