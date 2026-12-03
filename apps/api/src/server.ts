import mongoose from "mongoose";
import { createApp } from "./app";
import { env } from "./config/env";
import { ensureMongoConnection } from "./database/connection";
import { logger } from "./core/logger";

const app = createApp();

async function main() {
  await ensureMongoConnection();
  logger.info("MongoDB connected");

  const server = app.listen(env.PORT, () => logger.info("API listening on :" + env.PORT));

  const shutdown = async () => {
    server.close();
    await mongoose.disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

// Vercel imports this as a request handler. Only the local process entrypoint
// starts a listener.
if (require.main === module) {
  main().catch((err) => {
    logger.error({ errorName: err instanceof Error ? err.name : "UnknownError" }, "failed to start");
    process.exit(1);
  });
}

// export = emits module.exports for the CommonJS Express runtime.
export = app;
