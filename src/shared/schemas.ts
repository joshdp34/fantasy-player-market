import { z } from 'zod';

export const environmentSchema = z.enum(['local', 'staging', 'production']);
export const runtimeConfigSchema = z
  .object({
    ENVIRONMENT: environmentSchema,
    DEMO_DATA: z.enum(['true', 'false']),
    AUTH_BYPASS: z.literal('false'),
  })
  .superRefine((config, ctx) => {
    if (config.ENVIRONMENT !== 'local' && config.DEMO_DATA !== 'false') {
      ctx.addIssue({
        code: 'custom',
        message: 'Demo data is restricted to local development.',
      });
    }
  });

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('fpm'),
  database: z.literal('ready'),
});

export const apiErrorSchema = z.object({
  error: z.object({ code: z.string(), message: z.string() }),
});

/** Names that could imply official status are reserved, ignoring case. */
export const RESERVED_USERNAMES = [
  'admin',
  'administrator',
  'moderator',
  'support',
  'staff',
  'official',
  'system',
  'fpm',
];
/** Public ranking name (D19); the database enforces the same format. */
export const usernameSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]{2,19}$/)
  .refine((name) => !RESERVED_USERNAMES.includes(name.toLowerCase()));

export const positionSchema = z.enum(['QB', 'RB', 'WR', 'TE']);
export const marketQuerySchema = z
  .object({ position: positionSchema.optional() })
  .strict();
export const demoPlayerSchema = z.object({
  id: z.string().startsWith('demo-'),
  name: z.string(),
  position: positionSchema,
  priceCents: z.number().int().min(500).max(20_000),
});
export const demoMarketResponseSchema = z.object({
  demo: z.literal(true),
  players: z.array(demoPlayerSchema),
});

export type DemoPlayer = z.infer<typeof demoPlayerSchema>;
export type HealthResponse = z.infer<typeof healthResponseSchema>;

export const dataStatusSchema = z.object({
  latest: z
    .object({
      season: z.number().int(),
      week: z.number().int(),
      retrievedAt: z.iso.datetime(),
      completedAt: z.iso.datetime(),
      sourceUpdatedAt: z.array(
        z.object({ name: z.string(), updatedAt: z.iso.datetime().nullable() }),
      ),
      unresolvedCount: z.number().int().nonnegative(),
    })
    .nullable(),
});
export type DataStatus = z.infer<typeof dataStatusSchema>;
