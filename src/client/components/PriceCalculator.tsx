import { useState } from 'react';
import {
  calculateWeeklyPrice,
  DEFAULT_PRICING,
  type PricingConfig,
} from '../../shared/engine/pricing';
import {
  DEFAULT_SCORING,
  type ScoringConfig,
} from '../../shared/engine/scoring';
import { money, percent, sportOf } from '../api/participant';

const ORDINALS = [
  'Newest fantasy points',
  'Second-newest points',
  'Third-newest points',
  'Fourth-newest points',
  'Fifth-newest points',
  'Sixth-newest points',
  'Seventh-newest points',
  'Eighth-newest points',
  'Ninth-newest points',
  'Tenth-newest points',
];
/** Sample scores, newest first, for each league's rating window. */
const SAMPLE_POINTS: Record<string, string[]> = {
  NFL: ['25', '18', '12'],
  NCAAM: ['30', '22', '18', '25', '15'],
};

export function PriceCalculator({
  pricing = DEFAULT_PRICING,
  scoring = DEFAULT_SCORING,
  league = 'NFL',
}: {
  pricing?: PricingConfig;
  scoring?: ScoringConfig;
  league?: string;
}) {
  const sport = sportOf(league);
  const ratingWindow = pricing.weights.length;
  const [values, setValues] = useState({
    previous: '60',
    bought: '150',
    sold: '50',
    opening: '500',
  });
  const [points, setPoints] = useState(() =>
    Array.from(
      { length: ratingWindow },
      (_, i) => (SAMPLE_POINTS[sport.league] ?? [])[i] ?? '',
    ),
  );
  let result: ReturnType<typeof calculateWeeklyPrice> | null = null,
    error = '';
  try {
    const filled = points.map((v) => v.trim() !== '');
    if (!filled[0] || filled.some((f, i) => f && i > 0 && !filled[i - 1]))
      throw new Error(
        'Enter the newest score first, then consecutive older scores. Leave older scores blank for a short history.',
      );
    if (
      [values.previous, values.bought, values.sold, values.opening].some(
        (v) => !v.trim(),
      )
    )
      throw new Error('Complete the price and share fields.');
    const price = Number(values.previous) * 100;
    if (Math.abs(price - Math.round(price)) > 1e-8)
      throw new Error('Enter a price with no more than two decimal places.');
    result = calculateWeeklyPrice(
      {
        previousPriceCents: Math.round(price),
        fantasyPointsNewestFirst: points.filter((v) => v.trim()).map(Number),
        sharesBought: Number(values.bought),
        sharesSold: Number(values.sold),
        startingSharesOutstanding: Number(values.opening),
      },
      pricing,
    );
  } catch (e) {
    error = e instanceof Error ? e.message : 'Check the scenario inputs.';
  }
  const labels: Record<keyof typeof values, string> = {
    previous: 'Previous price ($)',
    bought: 'Shares bought',
    sold: 'Shares sold',
    opening: 'Opening shares outstanding',
  };
  const field = (key: keyof typeof values) => (
    <label key={key}>
      {labels[key]}
      <input
        type="number"
        step={key === 'previous' ? 'any' : '1'}
        value={values[key]}
        onChange={(e) => setValues({ ...values, [key]: e.target.value })}
      />
    </label>
  );
  return (
    <div className="participant">
      <section className="work-card">
        <p className="eyebrow">Try a scenario</p>
        <h2>Price calculator</h2>
        <p>
          This uses the same calculation as weekly settlement. Inputs are
          hypothetical; they do not place trades or change competition settings.
        </p>
        <div className="field-grid">
          {field('previous')}
          {points.map((value, index) => (
            <label key={`points-${index}`}>
              {ORDINALS[index]}
              <input
                type="number"
                step="any"
                value={value}
                onChange={(e) =>
                  setPoints(
                    points.map((v, i) => (i === index ? e.target.value : v)),
                  )
                }
              />
            </label>
          ))}
          {field('bought')}
          {field('sold')}
          {field('opening')}
        </div>
        {error && <p role="status">{error}</p>}
        {result && (
          <div className="calculator-result" aria-live="polite">
            <p>
              Calculated next price{' '}
              <strong>{money(result.finalPriceCents)}</strong> (
              {percent(result.percentageChange)})
            </p>
            <dl className="facts">
              <div>
                <dt>Weighted rating</dt>
                <dd>{result.performanceRating.toFixed(4)}</dd>
              </div>
              <div>
                <dt>Performance target</dt>
                <dd>{money(result.targetPrice * 100)}</dd>
              </div>
              <div>
                <dt>Smoothed price</dt>
                <dd>{money(result.fundamentalPrice * 100)}</dd>
              </div>
              <div>
                <dt>Demand adjustment</dt>
                <dd>{percent(result.demandAdjustment * 100)}</dd>
              </div>
              <div>
                <dt>Before bounds</dt>
                <dd>{money(result.unrestrictedPrice * 100)}</dd>
              </div>
              <div>
                <dt>Allowed range</dt>
                <dd>
                  {money(result.lowerLimitCents)} to{' '}
                  {money(result.upperLimitCents)}
                </dd>
              </div>
            </dl>
          </div>
        )}
        <details>
          <summary>How the calculation works</summary>
          <div className="explanation">
            <p>
              Newest-first weights:{' '}
              {pricing.weights.map((w) => Number(w.toFixed(4))).join(', ')}. A
              shorter history uses the first weights divided by their sum.
              No-history players use their frozen eligible positional median.
            </p>
            <p>
              Target = {pricing.basePrice} + {pricing.performanceMultiplier} ×
              rating. Smoothing moves the previous price {pricing.alpha * 100}%
              toward that target.
            </p>
            <p>
              Demand = (shares bought - shares sold) / max(opening shares,{' '}
              {pricing.liquidityFloor}), limited to -1 through 1. Multiply the
              smoothed price by (1 + {pricing.lambda} × demand).
            </p>
            <p>
              Round to cents and apply the {pricing.maxWeeklyChange * 100}%
              weekly limit and{' '}
              {pricing.maxPrice === null
                ? `the ${money(pricing.minPrice * 100)} minimum price`
                : `${money(pricing.minPrice * 100)}–${money(pricing.maxPrice * 100)} absolute bounds`}
              . Intermediate values above are displayed rounded; the calculation
              keeps full precision.
            </p>
          </div>
        </details>
      </section>
      <section className="work-card">
        <h2>Fantasy scoring</h2>
        <div className="table-scroll">
          <table>
            <caption className="sr-only">Points per statistic</caption>
            <thead>
              <tr>
                <th scope="col">Statistic</th>
                <th scope="col">Points per unit</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(scoring).map(([name, value]) => (
                <tr key={name}>
                  <th scope="row">
                    {sport.stats.find((stat) => stat.name === name)?.label ??
                      name.replaceAll('_', ' ')}
                  </th>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {sport.league === 'NFL' ? (
          <p>
            Confirmed inactive or active-but-unused games add a zero
            observation. A bye or explicit released-player no-game record adds
            none. Missing data blocks settlement.
          </p>
        ) : (
          <p>
            A player who did not play, or played zero minutes with no
            statistics, adds a zero observation. A player missing from the box
            score, a postponed game and tournament games add none. Missing data
            blocks settlement.
          </p>
        )}
      </section>
    </div>
  );
}
