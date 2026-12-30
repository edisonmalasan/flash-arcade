import { buildApp } from "./app.js";

async function main() {
  const { app, config, authService } = buildApp({ startHealthPoller: true });
  const seeded = await authService.ensureSeedAdmin();
  if (seeded) {
    console.log(`Seeded verified Admin player '${seeded.username}' (${seeded.id}).`);
  }
  await app.listen({ port: config.port, host: "0.0.0.0" });
  console.log(`Flash Arcade API listening on http://0.0.0.0:${config.port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
