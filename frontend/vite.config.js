import { readFile } from "node:fs/promises";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [{
    name: "local-multiome-review",
    configureServer(server) {
      const exports = {
        "/__local/neurog2-multiome.json": process.env.MULTIOME_PREVIEW_JSON,
        "/__local/neurog2-atac.json": process.env.MULTIOME_ATAC_JSON ?? (process.env.MULTIOME_PREVIEW_JSON ? "/private/tmp/neurog2-atac-review.json" : undefined),
      };
      for (const [route, path] of Object.entries(exports)) server.middlewares.use(route, async (request, response) => {
        if (!path || request.method !== "GET") {
          response.statusCode = 404;
          response.end();
          return;
        }
        try {
          const data = await readFile(path);
          response.setHeader("Content-Type", "application/json");
          response.setHeader("Cache-Control", "no-store");
          response.end(data);
        } catch {
          response.statusCode = 503;
          response.end();
        }
      });
    },
  }],
});
