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
    await runMarketJobs(env.DB);
  },
} satisfies ExportedHandler<Env>;
