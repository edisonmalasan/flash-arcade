import { buildApp } from "./app.js";

async function main() {
  const { app, config } = buildApp({ startHealthPoller: true });
  await app.listen({ port: config.port, host: "0.0.0.0" });
  console.log(`Flash Arcade API listening on http://0.0.0.0:${config.port}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
