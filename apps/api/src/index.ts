import { buildApp } from "./app.js";

async function main() {
  const { app, config, dataStore, authService, healthPoller } = buildApp({
    startHealthPoller: false,
  });

  if (dataStore.ensureSchema) {
    await dataStore.ensureSchema();
    console.log("Verified PostgreSQL core platform schema.");
  }

  const seededAdmin = await authService.ensureSeedAdmin();
  if (seededAdmin) {
    console.log(`Seeded verified Admin player '${seededAdmin.username}' (${seededAdmin.id}).`);
  }

  const seededPlayer = await authService.ensureSeedPlayer();
  if (seededPlayer) {
    console.log(`Seeded verified demo Player '${seededPlayer.username}' (${seededPlayer.id}).`);
  }

  healthPoller.start();

  await app.listen({ port: config.port, host: "0.0.0.0" });
  console.log(
    `Flash Arcade API listening on http://0.0.0.0:${config.port} (storage=${config.storageBackend})`,
  );

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void app.close().finally(() => process.exit(0));
    });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
