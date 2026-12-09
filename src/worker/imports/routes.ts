import { Hono } from 'hono';
import type { AppBindings } from '../app';
import {
  MAX_SCHEDULE_BYTES,
  scheduleDue,
  storeSchedule,
} from '../settlement/schedule';
import { HOOPR_CHUNK_BYTES } from '../../shared/hoopr-contract';
import { AuthError } from '../auth/security';
import { MAX_CHUNK_BYTES } from '../../shared/import-contract';
import {
  anyManifestSchema,
  AUTOMATIC_ACTOR,
  completeImport,
  importMode,
  ImportError,
  previewImport,
  registerImport,
  sha256,
  stageChunk,
} from './service';

type ImportEnv = {
  Bindings: AppBindings;
  Variables: { importActor: string; importMode: 'AUTOMATIC' | 'MANUAL' };
};
export const importRoutes = new Hono<ImportEnv>();

async function matches(secret: string | undefined, provided: string) {
  if (!secret || secret.length < 32) return false;
  const [a, b] = await Promise.all([sha256(secret), sha256(provided)]);
  let different = 0;
  for (let index = 0; index < a.length; index++)
    different |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return different === 0;
}
importRoutes.use('*', async (c, next) => {
  const token =
    c.req.header('Authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? '';
  if (token.length > 512)
    return c.json(
      {
        error: { code: 'UNAUTHORIZED', message: 'Invalid import credential.' },
      },
      401,
    );
  if (c.env.IMPORT_TOKEN && c.env.IMPORT_TOKEN === c.env.MANUAL_IMPORT_TOKEN)
    return c.json(
      {
        error: {
          code: 'INVALID_CONFIGURATION',
          message: 'Import credentials must be distinct.',
        },
      },
      503,
    );
  const [automatic, manual] = await Promise.all([
    matches(c.env.IMPORT_TOKEN, token),
    matches(c.env.MANUAL_IMPORT_TOKEN, token),
  ]);
  if (!automatic && !manual)
    return c.json(
      {
        error: {
          code: 'UNAUTHORIZED',
          message: 'An import credential is required.',
        },
      },
      401,
    );
  if (manual && !c.env.MANUAL_IMPORT_ACTOR?.trim())
    return c.json(
      {
        error: {
          code: 'INVALID_CONFIGURATION',
          message: 'Manual import owner is not configured.',
        },
      },
      503,
    );
  c.set('importMode', manual ? 'MANUAL' : 'AUTOMATIC');
  c.set('importActor', manual ? c.env.MANUAL_IMPORT_ACTOR! : AUTOMATIC_ACTOR);
  await next();
});

async function readBody(
  request: Request,
  max = MAX_CHUNK_BYTES,
): Promise<string> {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    throw new ImportError('Use application/json', 400);
  const reader = request.body?.getReader();
  if (!reader) throw new ImportError('Request body is required', 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > max) {
      await reader.cancel();
      throw new ImportError('Import body exceeds its size limit', 413);
    }
    chunks.push(part.value);
  }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const part of chunks) {
    joined.set(part, offset);
    offset += part.byteLength;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(
      joined,
    );
  } catch {
    throw new ImportError('Body must be UTF-8', 400);
  }
}

importRoutes.post('/', async (c) => {
  // A basketball manifest lists up to 1,500 expected games.
  const parsed = anyManifestSchema.safeParse(
    JSON.parse(await readBody(c.req.raw, 64 * 1024)),
  );
  if (!parsed.success)
    throw new ImportError(
      parsed.error.issues
        .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
        .join('; ')
        .slice(0, 2000),
    );
  if (parsed.data.mode !== c.get('importMode'))
    return c.json(
      {
        error: {
          code: 'FORBIDDEN',
          message: 'Credential cannot create this import type.',
        },
      },
      403,
    );
  return c.json(await registerImport(c.env.DB, parsed.data));
});
importRoutes.get('/schedule/due', async (c) => {
  const season = Number(c.req.query('season'));
  if (!Number.isInteger(season) || season < 1999 || season > 2100)
    throw new ImportError('Invalid schedule season', 400);
  const league = c.req.query('league') ?? 'NFL';
  if (league !== 'NFL' && league !== 'NCAAM')
    throw new ImportError('Invalid schedule league', 400);
  return c.json(await scheduleDue(c.env.DB, season, Date.now(), league));
});
importRoutes.post('/schedule', async (c) =>
  c.json(
    await storeSchedule(
      c.env.DB,
      JSON.parse(await readBody(c.req.raw, MAX_SCHEDULE_BYTES)),
    ),
  ),
);
importRoutes.use('/:id/*', async (c, next) => {
  const id = c.req.param('id');
  if (!id || !/^[a-f0-9]{64}$/.test(id))
    throw new ImportError('Invalid import ID', 400);
  if ((await importMode(c.env.DB, id)) !== c.get('importMode'))
    return c.json(
      {
        error: {
          code: 'FORBIDDEN',
          message: 'Credential cannot access this import type.',
        },
      },
      403,
    );
  await next();
});
importRoutes.put('/:id/chunks/:index', async (c) => {
  const index = c.req.param('index');
  if (!/^\d{1,2}$/.test(index))
    throw new ImportError('Invalid chunk index', 400);
  await stageChunk(
    c.env.DB,
    c.req.param('id'),
    Number(index),
    // stageChunk then requires the exact size its manifest records.
    await readBody(c.req.raw, Math.max(MAX_CHUNK_BYTES, HOOPR_CHUNK_BYTES)),
  );
  return c.json({ accepted: true });
});
importRoutes.get('/:id/preview', async (c) =>
  c.json(await previewImport(c.env.DB, c.req.param('id'))),
);
importRoutes.post('/:id/complete', async (c) => {
  // The manual operator must approve the exact preview content hash, never a moving latest import.
  if (
    c.get('importMode') === 'MANUAL' &&
    c.req.header('X-Approved-Import') !== c.req.param('id')
  )
    return c.json(
      {
        error: {
          code: 'APPROVAL_REQUIRED',
          message: 'Approve the exact preview import ID.',
        },
      },
      409,
    );
  return c.json(
    await completeImport(c.env.DB, c.req.param('id'), c.get('importActor')),
  );
});
importRoutes.onError(async (error, c) => {
  if (error instanceof AuthError)
    return c.json(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  const id = c.req.param('id');
  if (error instanceof ImportError && id && /^[a-f0-9]{64}$/.test(id)) {
    try {
      await c.env.DB.prepare(
        "UPDATE data_imports SET error_message=? WHERE id=? AND status='STAGING'",
      )
        .bind(error.message.slice(0, 2000), id)
        .run();
    } catch {
      /* Return the original error if recording the rejection also fails. */
    }
  }
  if (error instanceof ImportError)
    return c.json(
      { error: { code: 'IMPORT_REJECTED', message: error.message } },
      error.status,
    );
  if (error instanceof SyntaxError)
    return c.json(
      {
        error: {
          code: 'INVALID_JSON',
          message: 'Request body is not valid JSON.',
        },
      },
      400,
    );
  return c.json(
    {
      error: {
        code: 'IMPORT_FAILED',
        message: 'Import could not be processed; retry the same artifact.',
      },
    },
    500,
  );
});
