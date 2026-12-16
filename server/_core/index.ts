import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import { createServer } from "http";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { publicPlatformScript } from "./publicConfig";
import { appRouter } from "../routers";
import { createContext } from "./context";
import { serveStatic, setupVite } from "./vite";

function readSnapshot() {
  const snapPath = path.resolve(process.cwd(), "local-snapshot/status.json");
  if (!fs.existsSync(snapPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(snapPath, "utf-8"));
  } catch {
    return null;
  }
}

async function startServer() {
  const app = express();
  const server = createServer(app);
  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));
  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
  app.get("/api/auth/session", (_req, res) => {
    res.set("Cache-Control", "no-store").json({
      authenticated: false,
      username: null,
      csrf_token: null,
    });
  });
  app.post("/api/auth/login", (_req, res) => {
    res
      .status(503)
      .json({ error: "auth_available_on_lan_server_only" });
  });
  app.post("/api/auth/logout", (_req, res) => {
    res.json({ authenticated: false });
  });
  app.get("/api/status", (_req, res) => {
    res.set("Cache-Control", "no-store");
    const parsed = readSnapshot();
    if (!parsed) {
      res.status(503).json({ error: "snapshot_unavailable" });
      return;
    }
    res.json({ ...parsed, transport: "snapshot" });
  });
  app.get("/api/logs", (_req, res) => {
    res.set("Cache-Control", "no-store");
    const parsed = readSnapshot();
    res.json({ entries: Array.isArray(parsed?.activity_log) ? parsed.activity_log : [] });
  });
  app.get("/api/artifacts/:id", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.status(404).json({ error: "artifacts_available_on_lan_only" });
  });
  app.get("/api/platform/config.js", (_req, res) => {
    res
      .set("Cache-Control", "no-store")
      .type("application/javascript")
      .send(publicPlatformScript());
  });
  registerOAuthRoutes(app);
  app.use(
    "/api/trpc",
    createExpressMiddleware({
      router: appRouter,
      createContext,
    })
  );
  if (process.env.NODE_ENV === "development") {
    await setupVite(app, server);
  } else {
    serveStatic(app);
  }

  const port = Number(process.env.PORT || "3000");
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error("Invalid PORT");
  server.on("error", error => {
    console.error("Server failed:", error.message);
    process.exit(1);
  });
  server.listen(port, "0.0.0.0", () =>
    console.log(`Server listening on port ${port}`)
  );
}

startServer().catch(error => {
  console.error(error);
  process.exit(1);
});
