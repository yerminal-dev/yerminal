export type RgbColor = [number, number, number];

export function parseCssColor(value: string): RgbColor | null {
  const input = value.trim().toLowerCase();
  if (!input) return null;
  const hex = input.match(/^#([0-9a-f]{3,8})$/);
  if (hex) {
    const raw = hex[1];
    if (raw.length === 3 || raw.length === 4) {
      const chars = raw.slice(0, 3).split("").map((part) => part + part);
      return [parseInt(chars[0], 16), parseInt(chars[1], 16), parseInt(chars[2], 16)];
    }
    if (raw.length === 6 || raw.length === 8) {
      return [parseInt(raw.slice(0, 2), 16), parseInt(raw.slice(2, 4), 16), parseInt(raw.slice(4, 6), 16)];
    }
    return null;
  }
  const rgb = input.match(/^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)/);
  if (rgb) {
    const parts = [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
    if (parts.every((part) => Number.isFinite(part))) return [parts[0], parts[1], parts[2]];
  }
  return null;
}

export function colorWithAlpha(color: RgbColor, alpha: number): string {
  const safe = Math.max(0, Math.min(1, alpha));
  return `rgba(${Math.round(color[0])}, ${Math.round(color[1])}, ${Math.round(color[2])}, ${safe.toFixed(3)})`;
}

export function mixColors(first: RgbColor, second: RgbColor, amount: number): RgbColor {
  const t = Math.max(0, Math.min(1, amount));
  return [
    first[0] + (second[0] - first[0]) * t,
    first[1] + (second[1] - first[1]) * t,
    first[2] + (second[2] - first[2]) * t,
  ];
}
