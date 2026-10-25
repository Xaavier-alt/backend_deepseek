'use strict';
const cfg = require('./src/config');
const { createStore } = require('./src/store');
const { createApp } = require('./src/app');

(async () => {
  const store = await createStore(cfg);
  const server = await createApp(cfg, store);
  server.requestTimeout = 30000;
  server.headersTimeout = 15000;
  server.listen(cfg.port, () => console.log(`Xylex Gaming site running at ${cfg.baseUrl} (${cfg.isProd ? 'production' : 'development'})`));

  const shutdown = async () => { server.close(); await store.close(); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
})().catch((e) => { console.error('Failed to start:', e); process.exit(1); });
