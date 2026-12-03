if (process.platform === 'win32') {
  await import('../../scripts/start-local.mjs');
} else {
  await startConfiguredServer();
}

async function startConfiguredServer() {
  const { createWorkApp } = await import('./app.mjs');
  const port = Number(process.env.PORT || 4174);
  const host = process.env.HOST || '127.0.0.1';

  const app = await createWorkApp({
    database: process.env.DATABASE_URL,
    dataDirectory: process.env.DATA_DIR,
    yandexMapsApiKey: process.env.YANDEX_MAPS_API_KEY,
    yandexGeocoderApiKey: process.env.YANDEX_GEOCODER_API_KEY,
    publicBaseUrl: process.env.PUBLIC_BASE_URL,
    bootstrapAdmin: process.env.BOOTSTRAP_ADMIN_LOGIN
      ? { login: process.env.BOOTSTRAP_ADMIN_LOGIN, password: process.env.BOOTSTRAP_ADMIN_PASSWORD }
      : undefined,
  });

  app.server.listen(port, host, () => {
    console.log(`MAXIMUM server listening on http://${host}:${port}`);
  });

  const shutdown = signal => {
    console.log(`Received ${signal}; shutting down.`);
    app.close().then(() => process.exit(0), error => {
      console.error('Graceful shutdown failed', error);
      process.exit(1);
    });
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}
