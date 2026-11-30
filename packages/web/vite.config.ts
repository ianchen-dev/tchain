import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const backend = process.env.TCHAIN_BACKEND_URL;

export default defineConfig({
  plugins: [react(), {
    name: "tchain-build-info",
    writeBundle(options) {
      const directory = path.resolve(options.dir ?? "dist");
      const html = fs.readFileSync(path.join(directory, "index.html"), "utf8");
      fs.writeFileSync(path.join(directory, "build-info.json"), JSON.stringify({
        buildId: crypto.createHash("sha256").update(html).digest("hex").slice(0, 12),
        builtAt: new Date().toISOString()
      }, null, 2));
    }
  }, {
    name: "tchain-local-dev-boundary",
    configureServer(server) {
      if (!backend) throw new Error("Use pnpm dev <workspace> to select a workspace backend.");
      server.middlewares.use((req, res, next) => {
        const address = server.httpServer?.address();
        const port = address && typeof address !== "string" ? address.port : 5173;
        const host = `127.0.0.1:${port}`;
        if (req.headers.host !== host ||
            (req.headers.origin && req.headers.origin !== `http://${host}`) ||
            req.headers["sec-fetch-site"] === "cross-site") {
          res.statusCode = 403;
          res.end("Local development requests only");
          return;
        }
        next();
      });
    }
  }],
  worker: {
    format: "es"
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: backend ? {
      "/api": {
        target: backend,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (proxyReq, req) => {
            if (req.headers.origin) proxyReq.setHeader("origin", new URL(backend).origin);
            const token = process.env.TCHAIN_BACKEND_TOKEN;
            if (token) {
              proxyReq.setHeader("authorization", `Bearer ${token}`);
              proxyReq.setHeader("cookie", `tchain_token=${token}`);
            }
          });
        }
      }
    } : undefined
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/mermaid")) return "mermaid";
          if (id.includes("node_modules/highlight.js")) return "highlight";
          if (id.includes("node_modules/@xyflow")) return "xyflow";
        }
      }
    }
  }
});
