import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** WCAG 2.x relative luminance and contrast ratio. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const css = readFileSync(new URL('../../src/app/globals.css', import.meta.url), 'utf8');
const block = (start: string) => {
  const from = css.indexOf(start);
  return css.slice(from, css.indexOf('}', from));
};
const tokens = (text: string) =>
  Object.fromEntries(
    [...text.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [m[1]!, m[2]!]),
  );

const light = tokens(block(':root {'));
const dark = { ...light, ...tokens(block('@media (prefers-color-scheme: dark)')) };

const PAIRS: [string, string][] = [
  ['text', 'bg'],
  ['text', 'surface'],
  ['text', 'surface-alt'],
  ['muted', 'bg'],
  ['muted', 'surface'],
  ['muted', 'surface-alt'],
  ['primary', 'surface'],
  ['primary', 'bg'],
  ['primary', 'surface-alt'],
  ['primary-text', 'primary'],
  ['critical-text', 'critical-bg'],
  ['high-text', 'high-bg'],
  ['medium-text', 'medium-bg'],
  ['low-text', 'low-bg'],
  ['ok-text', 'surface'],
  ['bad-text', 'surface'],
];

describe.each([
  ['light', light],
  ['dark', dark],
] as const)('WCAG AA text contrast (%s theme)', (_name, palette) => {
  it.each(PAIRS)('%s on %s ≥ 4.5:1', (fg, bg) => {
    expect(palette[fg], `missing token ${fg}`).toBeDefined();
    expect(palette[bg], `missing token ${bg}`).toBeDefined();
    expect(contrast(palette[fg]!, palette[bg]!)).toBeGreaterThanOrEqual(4.5);
  });

  it('focus ring has ≥ 3:1 contrast against surfaces (WCAG 1.4.11)', () => {
    for (const bg of ['bg', 'surface', 'surface-alt']) {
      expect(contrast(palette.focus!, palette[bg]!)).toBeGreaterThanOrEqual(3);
    }
  });

  it('form-control borders have ≥ 3:1 contrast against the surfaces they sit on (WCAG 1.4.11)', () => {
    for (const bg of ['surface', 'surface-alt', 'bg']) {
      expect(contrast(palette['control-border']!, palette[bg]!)).toBeGreaterThanOrEqual(3);
    }
  });
});
