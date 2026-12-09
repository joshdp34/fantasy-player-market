import { expect, type Page } from '@playwright/test';
import {
  DEFAULT_PRICING,
  calculateWeeklyPrice,
} from '../../src/shared/engine/pricing';
import { DEFAULT_SCORING } from '../../src/shared/engine/scoring';
import { NCAAM } from '../../src/shared/sports';
import { valuePortfolio } from '../../src/shared/portfolio';
import type {
  Market,
  Player,
  Trade,
  TradePreview,
} from '../../src/client/api/participant';

// Fictional browser-only responses. They never enter development or hosted D1.
// `league: 'NCAAM'` serves a basketball competition (D33) with the same IDs.
export async function participantBrowser(
  page: Page,
  options: { league?: 'NFL' | 'NCAAM' } = {},
) {
  const basketball = options.league === 'NCAAM';
  const pricing = basketball
    ? { ...DEFAULT_PRICING, weights: NCAAM.weights }
    : DEFAULT_PRICING;
  const explanation = calculateWeeklyPrice(
    {
      previousPriceCents: 6000,
      fantasyPointsNewestFirst: basketball
        ? [30, 22, 18, 25, 15]
        : [25, 18, 12],
      sharesBought: 150,
      sharesSold: 50,
      startingSharesOutstanding: 500,
    },
    pricing,
  );
  const lead = basketball
      ? // Basketball teams are ESPN IDs with stored names.
        {
          name: 'Jordan Vale',
          position: 'G',
          team: '101',
          teamName: 'Lakeside',
        }
      : { name: 'Alex Rivers', position: 'QB', team: 'CHI' },
    second = basketball
      ? {
          name: 'Casey Holt',
          position: 'F',
          team: '102',
          teamName: 'Hillcrest',
        }
      : { name: 'Sam Fields', position: 'WR', team: 'GB' },
    competitionName = basketball ? 'Winter league' : 'Autumn league';
  // The games behind the lead player's price, newest first.
  const recentGames = (basketball ? [30, 22, 18, 25, 15] : [25, 18, 12]).map(
    (points, index) => ({
      points,
      kickoffAt: new Date(
        Date.UTC(2025, 11, 7) - index * (basketball ? 2 : 7) * 86400000,
      ).toISOString(),
    }),
  );
  const players: Player[] = [
    {
      playerId: 'qb',
      ...lead,
      playerStatus: 'ACTIVE',
      buyEnabled: 1,
      sellEnabled: 1,
      priceCents: 6000,
      rating: 20.3,
      targetDollars: 70.9,
      changePercent: 5,
      recentPoints: 25,
      recentGames,
      closedDemand: 0.2,
      closedVolume: 200,
      openingShares: 500,
      explanation,
    },
    {
      playerId: 'wr',
      ...second,
      playerStatus: 'ACTIVE',
      buyEnabled: 1,
      sellEnabled: 1,
      priceCents: 4000,
      rating: 10,
      targetDollars: 40,
      changePercent: -2,
      recentPoints: 10,
      recentGames: [],
      closedDemand: -0.1,
      closedVolume: 20,
      openingShares: 200,
      explanation: {},
    },
  ];
  const market: Market = {
    competitionId: 'a',
    priceVersionId: 'v1',
    periodId: 'period2',
    publishedAt: Date.now() - 86400000,
    status: 'OPEN',
    cutoff: Date.now() + 86400000,
    timeZone: 'America/Chicago',
    serverNow: Date.now(),
    scheduleExpiresAt: Date.now() + 3600000,
    week: 2,
    season: 2026,
    memberStatus: 'ACTIVE',
    pricing,
    scoring: basketball ? NCAAM.scoring : DEFAULT_SCORING,
    prices: players,
    ...(basketball
      ? {
          league: 'NCAAM',
          sport: 'basketball',
          finalWeek: 18,
          formulaVersion: 'fpm-v2',
        }
      : {}),
  };
  const state = {
    market,
    admitted: true,
    cash: 1000000,
    quantity: 0,
    basis: 0,
    failOnce: false,
    staleOnce: false,
    failReads: false,
    // Off by default so other tests do not also find the ticker's links.
    ticker: false,
    // More holdings beside the QB position, for tests that need several.
    extraHoldings: [] as {
      playerId: string;
      name: string;
      position: string;
      quantity: number;
      basisCents: number;
      priceCents: number;
    }[],
    requests: [] as Record<string, unknown>[],
    trades: [] as Trade[],
    snapshots: [] as Record<string, unknown>[],
    receipts: new Map<string, TradePreview & { tradeId: string }>(),
  };
  const portfolio = () => ({
    ...valuePortfolio({
      cashCents: state.cash,
      startingCashCents: 1000000,
      holdings: state.quantity
        ? [
            {
              playerId: 'qb',
              name: lead.name,
              position: lead.position,
              quantity: state.quantity,
              basisCents: state.basis,
              priceCents: players[0]!.priceCents,
            },
            ...state.extraHoldings,
          ]
        : state.extraHoldings,
      realized: [],
    }),
    competitionId: 'a',
    priceVersionId: market.priceVersionId,
    asOf: Date.now(),
    member: {
      id: 'membership',
      competition_id: 'a',
      user_id: 'alice',
      status: market.memberStatus,
      starting_cash_cents: 1000000,
      cash_balance_cents: state.cash,
    },
  });
  await page.route(
    'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
    (route) =>
      route.fulfill({
        contentType: 'application/javascript',
        body: "window.turnstile={render(element,options){options.callback('fixture-token');return 'fixture';},remove(){}};",
      }),
  );
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()),
      p = url.pathname;
    const json = (value: unknown, status = 200) =>
      route.fulfill({ status, json: value });
    if (p === '/api/auth/me')
      return json({
        user: {
          id: 'alice',
          name: 'Alice',
          username: 'alice_fpm',
          role: 'user',
        },
        csrfToken: 'fixture-csrf',
      });
    if (p === '/api/auth/config')
      return json({
        enabled: true,
        provider: 'google',
        turnstileSiteKey: 'fixture-site',
      });
    if (p === '/api/data-status') return json({ latest: null });
    if (p === '/api/competitions')
      return json({
        memberships: state.admitted
          ? [
              {
                id: 'a',
                name: competitionName,
                ...(basketball ? { league: 'NCAAM' } : {}),
                season: 2026,
                status: market.memberStatus,
                competition_status: 'ACTIVE',
                cash_balance_cents: state.cash,
              },
            ]
          : [],
      });
    if (p === '/api/competitions/open')
      return json({
        competitions: [
          {
            id: 'a',
            name: competitionName,
            league: basketball ? 'NCAAM' : 'NFL',
            season: 2026,
            starting_cash_cents: 1000000,
            member_status: state.admitted ? market.memberStatus : null,
          },
        ],
      });
    if (p === '/api/competitions/join') {
      expect(route.request().headers()['x-csrf-token']).toBe('fixture-csrf');
      expect(route.request().postDataJSON()).toEqual({
        competitionId: 'a',
        turnstileToken: 'fixture-token',
      });
      state.admitted = true;
      return json({ status: 'ACTIVE', startingCashCents: 1000000 });
    }
    if (state.failReads && p === '/api/competitions/a/market')
      return json(
        {
          error: {
            code: 'UNAVAILABLE',
            message: 'Market could not be refreshed.',
          },
        },
        503,
      );
    if (p === '/api/competitions/a/market')
      return json({ ...market, serverNow: Date.now() });
    if (p === '/api/competitions/a/ticker')
      return json({
        competitionId: 'a',
        week: market.week,
        positions: state.ticker
          ? [
              {
                position: lead.position,
                movers: [
                  {
                    playerId: 'qb',
                    name: lead.name,
                    team: lead.team,
                    priceCents: 6000,
                    changePercent: 4.25,
                  },
                ],
              },
              {
                position: second.position,
                movers: [
                  {
                    playerId: 'wr',
                    name: second.name,
                    team: second.team,
                    priceCents: 4000,
                    changePercent: -2.5,
                  },
                ],
              },
            ]
          : [],
      });
    if (
      p === '/api/competitions/a/portfolio' ||
      p === '/api/competitions/a/my-portfolio'
    )
      return json(portfolio());
    if (p === '/api/competitions/a/portfolio/history')
      return json({ snapshots: state.snapshots });
    if (p === '/api/competitions/a/trades')
      return json({ trades: state.trades, nextCursor: null });
    if (p === '/api/competitions/a/leaderboard')
      return json({
        priceVersionId: market.priceVersionId,
        period: market.week - 1,
        season: market.season,
        week: market.week - 1,
        window: url.searchParams.get('window'),
        rows: [
          {
            userId: 'alice',
            username: 'alice_fpm',
            totalCents: portfolio().totalValueCents,
            baselineCents: 1000000,
            baselinePeriod: 0,
            returnPercent: portfolio().seasonReturnPercent,
            gainCents: portfolio().totalGainCents,
            rank: url.searchParams.get('window') === 'four-week' ? null : 1,
            unavailableReason:
              url.searchParams.get('window') === 'four-week'
                ? 'INCOMPLETE_WINDOW'
                : null,
          },
        ],
      });
    if (/^\/api\/competitions\/a\/players\/[^/]+\/prices$/.test(p)) {
      const now = Date.now(),
        hour = 3600000;
      return json({
        competitionId: 'a',
        playerId: p.split('/').at(-2),
        serverNow: now,
        points: [
          { t: now - 240 * hour, priceCents: 5800 },
          { t: now - 72 * hour, priceCents: 5900 },
          { t: now - 30 * hour, priceCents: 5950 },
          { t: now - 2 * hour, priceCents: players[0]!.priceCents },
        ],
      });
    }
    if (p.startsWith('/api/competitions/a/players/'))
      return json({
        playerId: p.split('/').at(-1),
        priceVersionId: market.priceVersionId,
        history: [
          {
            period: 0,
            priceCents: 5800,
            targetDollars: 65,
            publishedAt: market.publishedAt - 86400000,
            explanation: {},
          },
          {
            period: market.week - 1,
            priceCents: players[0]!.priceCents,
            targetDollars: 70.9,
            publishedAt: market.publishedAt,
            explanation,
          },
        ],
        ...(basketball
          ? {
              league: 'NCAAM',
              observations: [
                {
                  observation: {
                    gameId: 'espn:game-1',
                    revisionId: 'import-1:espn:game-1',
                    kickoffAt: new Date(
                      market.cutoff - 4 * 86400000,
                    ).toISOString(),
                    availableAt: new Date(
                      market.cutoff - 3 * 86400000,
                    ).toISOString(),
                    participation: 'PLAYED',
                    fantasyPoints: 30,
                    contributions: {
                      points: 18,
                      rebounds: 6,
                      assists: 3,
                      steals: 3,
                      blocks: 0,
                      turnovers: -2,
                    },
                  },
                  stats: {
                    points: 18,
                    rebounds: 5,
                    assists: 2,
                    steals: 1,
                    blocks: 0,
                    turnovers: 2,
                    minutes: 31,
                  },
                },
              ],
              games: [
                {
                  homeTeam: '101',
                  awayTeam: '102',
                  homeName: 'Lakeside',
                  awayName: 'Hillcrest',
                  kickoffAt: new Date(market.cutoff).toISOString(),
                  status: 'SCHEDULED',
                  kind: 'REGULAR',
                },
                {
                  homeTeam: '103',
                  awayTeam: '101',
                  homeName: 'Riverton',
                  awayName: 'Lakeside',
                  kickoffAt: new Date(
                    market.cutoff + 3 * 86400000,
                  ).toISOString(),
                  status: 'SCHEDULED',
                  kind: 'REGULAR',
                },
              ],
            }
          : {
              observations: [],
              games: [
                {
                  homeTeam: 'CHI',
                  awayTeam: 'GB',
                  kickoffAt: new Date(market.cutoff).toISOString(),
                  status: 'SCHEDULED',
                },
              ],
            }),
      });
    if (p.includes('/trades/')) {
      const body = route.request().postDataJSON();
      expect(route.request().headers()['x-csrf-token']).toBe('fixture-csrf');
      const side = p.endsWith('/preview')
        ? body.side
        : p.endsWith('/buy')
          ? 'BUY'
          : 'SELL';
      const amount = body.quantity * players[0]!.priceCents;
      const preview: TradePreview = {
        allowed: true,
        violations: [],
        side,
        playerId: body.playerId,
        priceVersionId: market.priceVersionId,
        quantity: body.quantity,
        priceCents: players[0]!.priceCents,
        livePricing: false,
        quoteCents: players[0]!.priceCents,
        nextQuoteCents: players[0]!.priceCents,
        amountCents: amount,
        remainingCashCents: state.cash + (side === 'BUY' ? -amount : amount),
        resultingQuantity:
          state.quantity + (side === 'BUY' ? body.quantity : -body.quantity),
        resultingBasisCents: state.basis + amount,
        basisDeltaCents: amount,
        realizedGainCents: 0,
        portfolioValueCents: portfolio().totalValueCents,
        positionValueCents: amount,
      };
      if (p.endsWith('/preview')) {
        if (body.quantity > 33) {
          preview.allowed = false;
          preview.violations = [
            {
              code: 'CONCENTRATION_LIMIT',
              message:
                'The resulting position exceeds the concentration limit.',
            },
          ];
        }
        return json(preview);
      }
      state.requests.push(body);
      if (state.staleOnce) {
        state.staleOnce = false;
        market.priceVersionId = 'v2';
        return json(
          {
            error: {
              code: 'STALE_PRICE',
              message: 'Prices changed. Request a new preview.',
            },
          },
          409,
        );
      }
      if (state.receipts.has(body.idempotencyKey))
        return json(state.receipts.get(body.idempotencyKey));
      state.cash = preview.remainingCashCents!;
      state.quantity = preview.resultingQuantity!;
      state.basis = preview.resultingBasisCents!;
      const receipt = { ...preview, tradeId: `trade-${state.trades.length}` };
      state.receipts.set(body.idempotencyKey, receipt);
      state.trades.unshift({
        id: receipt.tradeId,
        playerId: 'qb',
        side,
        quantity: body.quantity,
        priceCents: preview.priceCents!,
        amountCents: amount,
        executedAt: Date.now(),
        realizedGainCents: 0,
      });
      if (state.failOnce) {
        state.failOnce = false;
        return route.abort('failed');
      }
      return json(receipt);
    }
    return json(
      { error: { code: 'NOT_FOUND', message: 'Fixture endpoint not found' } },
      404,
    );
  });
  return {
    state,
    portfolio,
    publish() {
      market.priceVersionId = 'v2';
      market.week = 3;
      market.periodId = 'period3';
      market.publishedAt = Date.now();
      players[0]!.priceCents = 6600;
      players[0]!.changePercent = 10;
      state.snapshots = [
        {
          period: 2,
          week: 2,
          priceVersionId: 'v2',
          totalCents: portfolio().totalValueCents,
          cashCents: state.cash,
          holdingsValueCents: state.quantity * 6600,
          seasonReturnPercent: portfolio().seasonReturnPercent,
        },
      ];
    },
  };
}
