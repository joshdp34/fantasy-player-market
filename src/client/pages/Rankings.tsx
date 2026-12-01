import { useState } from 'react';
import {
  money,
  percent,
  returnReason,
  type Rankings,
} from '../api/participant';
export function RankingTable({
  rankings,
  userId,
  offseason = false,
}: {
  rankings: Rankings[];
  userId: string;
  /** True while a continuous competition waits for the next season (D22). */
  offseason?: boolean;
}) {
  const [window, setWindow] = useState('season'),
    ranking = rankings.find((r) => r.window === window)!;
  return (
    <section className="work-card">
      <div className="section-heading">
        <h2>Rankings</h2>
        <label>
          Ranking window
          <select value={window} onChange={(e) => setWindow(e.target.value)}>
            <option value="season">Overall</option>
            <option value="weekly">Weekly</option>
            <option value="four-week">Four weeks</option>
            <option value="season-to-date">Season to date</option>
          </select>
        </label>
      </div>
      <p>
        {window === 'season'
          ? "Overall ranks compare total portfolio value for the season. Returns use each member's starting cash."
          : window === 'weekly'
            ? 'Weekly returns compare this settlement with the preceding settlement. The first period uses starting cash.'
            : window === 'four-week'
              ? 'Four-week returns compare this settlement with the settlement four periods earlier. A window starting in period one uses starting cash.'
              : "Season-to-date returns compare this settlement with each member's value entering the season: the previous season's final settlement, or starting cash in the first season."}{' '}
        Ties share a rank. Weekly, four-week and season-to-date rankings require
        full periods after joining.
      </p>
      <p className="data-caption">
        {ranking.period === null
          ? window === 'season'
            ? 'No weekly settlement published yet. Overall values use the opening prices until the first week settles.'
            : 'No weekly settlement published yet.'
          : offseason
            ? `Final standings for the ${ranking.season} regular season, from its week ${ranking.week} settlement. Rankings update after week 1 of the next season settles.`
            : ranking.season !== null
              ? `Published ${ranking.season} week ${ranking.week} (period ${ranking.period}).`
              : `Published period ${ranking.period}.`}{' '}
        Open-period trades do not change these standings.
      </p>
      {!ranking.rows.length ? (
        <p>No ranked members yet.</p>
      ) : (
        <div
          className="table-scroll"
          tabIndex={0}
          role="region"
          aria-label="Rankings"
        >
          <table>
            <caption className="sr-only">
              {window} standings in virtual dollars
            </caption>
            <thead>
              <tr>
                {[
                  'Rank',
                  'Member',
                  'Portfolio value',
                  'Baseline',
                  'Gain',
                  'Return / availability',
                ].map((h) => (
                  <th scope="col" key={h}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ranking.rows.map((row) => (
                <tr
                  className={row.userId === userId ? 'your-row' : ''}
                  key={row.userId}
                >
                  <td>{row.rank ?? '—'}</td>
                  <th scope="row">
                    {row.username ?? 'Unnamed member'}
                    {row.userId === userId ? ' (you)' : ''}
                  </th>
                  <td>{money(row.totalCents)}</td>
                  <td>{money(row.baselineCents)}</td>
                  <td>{money(row.gainCents)}</td>
                  <td>
                    {row.unavailableReason
                      ? returnReason(row.unavailableReason)
                      : percent(row.returnPercent)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
