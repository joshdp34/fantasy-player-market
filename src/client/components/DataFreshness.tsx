import { useEffect, useState } from 'react';
import { fetchDataStatus } from '../api/client';
import type { DataStatus } from '../../shared/schemas';

const sourceNames: Record<string, string> = {
  stats: 'Player statistics',
  games: 'Schedule',
  rosters: 'Weekly rosters',
  snaps: 'Snap counts',
  pbp: 'Play-by-play',
};
const displayTime = (value: string) =>
  new Intl.DateTimeFormat(undefined, {
    timeZone: 'America/Chicago',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value)) + ' CT';

export function DataFreshness({ refreshToken }: { refreshToken?: number }) {
  const [data, setData] = useState<DataStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetchDataStatus(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) {
          setData(result);
          setFailed(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [refreshToken]);
  if (failed)
    return (
      <p className="data-caption">
        NFL data status is temporarily unavailable. Refresh to try again.
      </p>
    );
  if (!data)
    return <p className="data-caption">Checking NFL data updates...</p>;
  if (!data.latest)
    return <p className="data-caption">No NFL data has been imported yet.</p>;
  const latest = data.latest;
  return (
    <aside className="panel-note" aria-label="NFL data updates">
      <div>
        <p>
          NFL {latest.season}, week {latest.week}: received{' '}
          <time dateTime={latest.retrievedAt}>
            {displayTime(latest.retrievedAt)}
          </time>
          .
        </p>
        <p>
          Prices update after settlement approval. This is not live scoring.
        </p>
        <details>
          <summary>Source update times</summary>
          <ul>
            {latest.sourceUpdatedAt.map((source) => (
              <li key={source.name}>
                {sourceNames[source.name] ?? source.name}:{' '}
                {source.updatedAt ? (
                  <time dateTime={source.updatedAt}>
                    {displayTime(source.updatedAt)}
                  </time>
                ) : (
                  'Not supplied by source'
                )}
              </li>
            ))}
          </ul>
        </details>
      </div>
    </aside>
  );
}
