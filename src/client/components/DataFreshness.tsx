import { useEffect, useState } from 'react';
import { fetchDataStatus } from '../api/client';
import type { DataStatus } from '../../shared/schemas';
import { sportForLeague } from '../../shared/sports';

const sourceNames: Record<string, string> = {
  stats: 'Player statistics',
  games: 'Schedule',
  rosters: 'Weekly rosters',
  snaps: 'Snap counts',
  pbp: 'Play-by-play',
  mbb_player_box: 'Box scores',
  mbb_schedule: 'Schedule',
  espn: 'ESPN game summaries',
};
const displayTime = (value: string) =>
  new Intl.DateTimeFormat(undefined, {
    timeZone: 'America/Chicago',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(value)) + ' CT';

/** Import freshness for one league's data; NFL unless `league` names another. */
export function DataFreshness({
  refreshToken,
  league = 'NFL',
}: {
  refreshToken?: number;
  league?: string;
}) {
  const label = league === 'NFL' ? 'NFL' : sportForLeague(league).name;
  const [data, setData] = useState<DataStatus | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetchDataStatus(controller.signal, league)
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
  }, [refreshToken, league]);
  if (failed)
    return (
      <p className="data-caption">
        {label} data status is temporarily unavailable. Refresh to try again.
      </p>
    );
  if (!data)
    return <p className="data-caption">Checking {label} data updates...</p>;
  if (!data.latest)
    return (
      <p className="data-caption">No {label} data has been imported yet.</p>
    );
  const latest = data.latest;
  return (
    <aside className="panel-note" aria-label={`${label} data updates`}>
      <div>
        <p>
          {label} {latest.season}, week {latest.week}: received{' '}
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
