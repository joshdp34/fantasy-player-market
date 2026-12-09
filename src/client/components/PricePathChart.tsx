import { useEffect, useState } from 'react';
import { api, base, money, time } from '../api/participant';
import {
  PRICE_RANGES,
  pointsInRange,
  type PricePath,
  type PriceRange,
} from '../../shared/price-path';

/**
 * The player's price over the last 24 hours, the past week or all time. The
 * line steps at each change, because a price holds until the next trade or
 * publication.
 */
export function PricePathChart({
  competitionId,
  playerId,
  name,
  priceCents,
}: {
  competitionId: string;
  playerId: string;
  name: string;
  /** The live price on screen; a change reloads the path. */
  priceCents: number;
}) {
  const [range, setRange] = useState<PriceRange>('week');
  const [path, setPath] = useState<PricePath | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<PricePath>(
      `${base(competitionId)}/players/${encodeURIComponent(playerId)}/prices`,
      controller.signal,
    )
      .then((value) => {
        if (controller.signal.aborted) return;
        setPath(value);
        setError('');
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e instanceof Error ? e.message : 'Price path unavailable.');
      });
    return () => controller.abort();
  }, [competitionId, playerId, priceCents]);

  const title = `${name}: price over time`;
  const current =
    path?.playerId === playerId && path.competitionId === competitionId
      ? path
      : null;
  const shown = current
    ? pointsInRange(current.points, range, current.serverNow)
    : [];
  return (
    <figure className="history-chart price-path">
      <figcaption>{title}</figcaption>
      <div className="range-buttons" role="group" aria-label="Time range">
        {(Object.keys(PRICE_RANGES) as PriceRange[]).map((key) => (
          <button
            key={key}
            type="button"
            className="range-button"
            aria-pressed={range === key}
            onClick={() => setRange(key)}
          >
            {PRICE_RANGES[key].label}
          </button>
        ))}
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !current ? (
        <p role="status">Loading price changes...</p>
      ) : shown.length < 2 ? (
        <p>No prices in this range yet.</p>
      ) : (
        <PathSvg title={title} points={shown} />
      )}
      {shown.length >= 2 && (
        <details>
          <summary>View price changes</summary>
          <div
            className="table-scroll"
            tabIndex={0}
            role="region"
            aria-label={`${title} values`}
          >
            <table>
              <caption className="sr-only">
                {title}, {PRICE_RANGES[range].label}, Central time
              </caption>
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Price</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p, i) => (
                  <tr key={`${p.t}-${i}`}>
                    <th scope="row">{time(p.t)}</th>
                    <td>{money(p.priceCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </figure>
  );
}

function PathSvg({
  title,
  points,
}: {
  title: string;
  points: { t: number; priceCents: number }[];
}) {
  const first = points[0]!,
    last = points.at(-1)!;
  const values = points.map((p) => p.priceCents);
  const low = Math.min(...values),
    high = Math.max(...values);
  const x = (t: number) =>
    50 + ((t - first.t) * 500) / Math.max(1, last.t - first.t);
  const y = (v: number) => 180 - ((v - low) * 140) / Math.max(100, high - low);
  // Hold each price flat until the next change, then step.
  const line = points
    .flatMap((p, i) =>
      i === 0
        ? [`${x(p.t)},${y(p.priceCents)}`]
        : [
            `${x(p.t)},${y(points[i - 1]!.priceCents)}`,
            `${x(p.t)},${y(p.priceCents)}`,
          ],
    )
    .join(' ');
  const change = last.priceCents - first.priceCents;
  return (
    <>
      <p>
        From {money(first.priceCents)} to {money(last.priceCents)} (
        {change >= 0 ? '+' : ''}
        {((change / first.priceCents) * 100).toFixed(2)}%). Low {money(low)},
        high {money(high)}.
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
        <text
          x="44"
          y={y(high) + 4}
          textAnchor="end"
          fontSize="12"
          style={{ fill: 'var(--muted)' }}
        >
          {money(high)}
        </text>
        {high !== low && (
          <text
            x="44"
            y={y(low) + 4}
            textAnchor="end"
            fontSize="12"
            style={{ fill: 'var(--muted)' }}
          >
            {money(low)}
          </text>
        )}
        <polyline
          fill="none"
          style={{ stroke: 'var(--chart-line)' }}
          strokeWidth="3"
          strokeLinejoin="round"
          points={line}
        />
        <text x="50" y="208" fontSize="12" style={{ fill: 'var(--muted)' }}>
          {time(first.t)}
        </text>
        <text
          x="550"
          y="208"
          textAnchor="end"
          fontSize="12"
          style={{ fill: 'var(--muted)' }}
        >
          Now
        </text>
      </svg>
    </>
  );
}
