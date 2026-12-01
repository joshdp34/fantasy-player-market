import { parse } from 'jsonc-parser';

export function parseConfig(source) {
  const errors = [];
  const config = parse(source, errors, { allowTrailingComma: true });
  if (errors.length || !config || typeof config !== 'object') {
    throw new Error('Invalid Wrangler JSONC configuration.');
  }
  return config;
}

export function validateConfig(config, deployEnvironment) {
  const errors = [];
  for (const name of ['staging', 'production']) {
    const settings = config.env?.[name];
    if (!settings || settings.vars?.ENVIRONMENT !== name) {
      errors.push(`${name}: an explicit matching ENVIRONMENT is required.`);
    }
    if (settings?.vars?.AUTH_BYPASS !== 'false') {
      errors.push(`${name}: AUTH_BYPASS must be false.`);
    }
    if (settings?.vars?.DEMO_DATA !== 'false') {
      errors.push(`${name}: DEMO_DATA must be false.`);
    }
    if (
      settings?.d1_databases?.find((db) => db.binding === 'DB')
        ?.database_name !== `fpm-${name}`
    ) {
      errors.push(`${name}: a separate D1 binding is required.`);
    }
  }
  if (deployEnvironment) {
    if (!['staging', 'production'].includes(deployEnvironment)) {
      errors.push(
        'Deployment requires staging or production. Local configuration cannot be deployed.',
      );
    } else {
      const id = config.env?.[deployEnvironment]?.d1_databases?.find(
        (db) => db.binding === 'DB',
      )?.database_id;
      if (
        !id ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id) ||
        /^0{8}-/.test(id)
      ) {
        errors.push(
          `${deployEnvironment}: provision D1 and set its real database_id before deployment.`,
        );
      }
      const stagingId = config.env?.staging?.d1_databases?.[0]?.database_id;
      const productionId =
        config.env?.production?.d1_databases?.[0]?.database_id;
      if (stagingId && stagingId === productionId)
        errors.push('Staging and production must use different databases.');
    }
  }
  return errors;
}
