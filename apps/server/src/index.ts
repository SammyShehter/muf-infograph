import { createApp } from "./app.js";

const app = await createApp();
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    void app.close();
  });
await app.listen({ port: Number(process.env.PORT ?? 8080), host: "0.0.0.0" });
