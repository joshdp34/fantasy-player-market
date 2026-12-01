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
import { money, percent } from '../api/participant';

export function PriceCalculator({
  pricing = DEFAULT_PRICING,
  scoring = DEFAULT_SCORING,
}: {
  pricing?: PricingConfig;
  scoring?: ScoringConfig;
}) {
  const [values, setValues] = useState({
    previous: '60',
    newest: '25',
    second: '18',
    third: '12',
    bought: '150',
    sold: '50',
    opening: '500',
  });
  let result: ReturnType<typeof calculateWeeklyPrice> | null = null,
    error = '';
  try {
    const points = [values.newest, values.second, values.third];
    if (!values.newest.trim() || (!values.second.trim() && values.third.trim()))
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
    newest: 'Newest fantasy points',
    second: 'Second-newest points',
    third: 'Third-newest points',
    bought: 'Shares bought',
    sold: 'Shares sold',
    opening: 'Opening shares outstanding',
  };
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
          {(Object.keys(values) as (keyof typeof values)[]).map((key) => (
            <label key={key}>
              {labels[key]}
              <input
                type="number"
                step={['bought', 'sold', 'opening'].includes(key) ? '1' : 'any'}
                value={values[key]}
                onChange={(e) =>
                  setValues({ ...values, [key]: e.target.value })
                }
              />
            </label>
          ))}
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
              Newest-first weights: {pricing.weights.join(', ')}. One- and
              two-game histories use those weights divided by their sum.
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
              weekly limit and {money(pricing.minPrice * 100)}–
              {money(pricing.maxPrice * 100)} absolute bounds. Intermediate
              values above are displayed rounded; the calculation keeps full
              precision.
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
                  <th scope="row">{name.replaceAll('_', ' ')}</th>
                  <td>{value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Confirmed inactive or active-but-unused games add a zero observation.
          A bye or explicit released-player no-game record adds none. Missing
          data blocks settlement.
        </p>
      </section>
    </div>
  );
}
