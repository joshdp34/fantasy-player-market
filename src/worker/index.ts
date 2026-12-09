import { app } from './app';
import { runtimeConfigSchema } from '../shared/schemas';
import { runMarketJobs } from './settlement/jobs';

export default {
  fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api' || pathname.startsWith('/api/'))
      return app.fetch(request, env, ctx);
    return env.ASSETS.fetch(request);
  },
  async scheduled(_controller, env) {
    runtimeConfigSchema.parse(env);
    const secrets = env as Env & { SCHEDULE_DISPATCH_TOKEN?: string };
    await runMarketJobs(env.DB, {
      token: secrets.SCHEDULE_DISPATCH_TOKEN,
      repository: secrets.SCHEDULE_REPOSITORY,
    });
  },
} satisfies ExportedHandler<Env>;
