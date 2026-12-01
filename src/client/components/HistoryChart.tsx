import { money } from '../api/participant';

export function HistoryChart({
  title,
  rows,
  target = false,
}: {
  title: string;
  rows: { label: string; cents: number; targetCents?: number }[];
  target?: boolean;
}) {
  if (!rows.length) return <p>No published history yet.</p>;
  const values = rows.flatMap((r) =>
    r.targetCents === undefined ? [r.cents] : [r.cents, r.targetCents],
  );
  const low = Math.min(...values),
    high = Math.max(...values);
  const x = (i: number) => 50 + (i * 500) / Math.max(1, rows.length - 1);
  const y = (v: number) => 180 - ((v - low) * 140) / Math.max(100, high - low);
  return (
    <figure className="history-chart">
      <figcaption>{title}</figcaption>
      <p>
        {rows[0]!.label}: {money(rows[0]!.cents)}. Latest:{' '}
        {money(rows.at(-1)!.cents)}.
      </p>
      <svg
        viewBox="0 0 600 220"
        role="img"
        aria-label={`${title}. Exact values are in the table below.`}
      >
        <line
          x1="50"
          x2="550"
          y1="180"
          y2="180"
          style={{ stroke: 'var(--chart-grid)' }}
        />
        <polyline
          fill="none"
          style={{ stroke: 'var(--chart-line)' }}
          strokeWidth="3"
          points={rows.map((r, i) => `${x(i)},${y(r.cents)}`).join(' ')}
        />
        {target && (
          <polyline
            fill="none"
            style={{ stroke: 'var(--chart-target)' }}
            strokeWidth="2"
            strokeDasharray="6 4"
            points={rows
              .map((r, i) => `${x(i)},${y(r.targetCents ?? r.cents)}`)
              .join(' ')}
          />
        )}
        {rows.map((r, i) => (
          <circle
            key={r.label}
            cx={x(i)}
            cy={y(r.cents)}
            r="4"
            style={{ fill: 'var(--chart-line)' }}
          />
        ))}
        <text x="50" y="208" fontSize="12" style={{ fill: 'var(--muted)' }}>
          {rows[0]!.label}
        </text>
        <text
          x="550"
          y="208"
          textAnchor="end"
          fontSize="12"
          style={{ fill: 'var(--muted)' }}
        >
          {rows.at(-1)!.label}
        </text>
      </svg>
      {target && (
        <p>Solid teal: published price. Dashed violet: performance target.</p>
      )}
      <details>
        <summary>View chart values</summary>
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label={`${title} values`}
        >
          <table>
            <caption className="sr-only">{title} in virtual dollars</caption>
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Value</th>
                {target && <th scope="col">Target</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <th scope="row">{r.label}</th>
                  <td>{money(r.cents)}</td>
                  {target && <td>{money(r.targetCents)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
