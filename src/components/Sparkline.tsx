interface SparklineProps {
  readonly values: readonly number[];
  /** Plain-language description for screen readers. */
  readonly label: string;
}

const WIDTH = 120;
const HEIGHT = 32;
const PAD = 3;

/** Tiny inline trend line. It is decorative support; the table row carries the same facts as text. */
export function Sparkline({ values, label }: SparklineProps) {
  if (values.length < 2) return <span>—</span>;
  const max = Math.max(...values, 1);
  const step = (WIDTH - PAD * 2) / (values.length - 1);
  const points = values
    .map(
      (v, i) =>
        `${(PAD + i * step).toFixed(1)},${(HEIGHT - PAD - (v / max) * (HEIGHT - PAD * 2)).toFixed(1)}`,
    )
    .join(' ');
  return (
    <svg className="spark" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label={label}>
      <title>{label}</title>
      <line x1={PAD} x2={WIDTH - PAD} y1={HEIGHT - PAD} y2={HEIGHT - PAD} />
      <polyline points={points} />
    </svg>
  );
}
