import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { handleLeaderboardApi, type LeaderboardDb } from "./leaderboard";
import { handleApiRequest, type AuthEnv } from "./oauth";

const assets = new Map(Array.from(new Bun.Glob("*").scanSync("public"), name => [
  "/" + name, "public/" + name,
] as const));
assets.set("/", "public/index.html");

const env: AuthEnv = {
  GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID,
  GITHUB_CLIENT_SECRET: process.env.GITHUB_CLIENT_SECRET,
  SESSION_SECRET: process.env.SESSION_SECRET,
  APP_ORIGIN: process.env.APP_ORIGIN,
};

mkdirSync(".data", { recursive: true });
const sqlite = new Database(".data/leaderboard.sqlite", { create: true });
const db: LeaderboardDb = {
  exec: async (sql) => { sqlite.exec(sql); },
  all: async <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as T[],
  run: async (sql, ...params) => { sqlite.prepare(sql).run(...params); },
};

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 4367,
  idleTimeout: 40,
  maxRequestBodySize: 2048,
  async fetch(req, srv) {
    const auth = await handleApiRequest(req, env);
    if (auth) return auth;
    const { pathname } = new URL(req.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return handleLeaderboardApi(req, db, {
        clientId: srv.requestIP(req)?.address ?? "local",
        rateLimitSecret: env.SESSION_SECRET?.trim() || env.GITHUB_CLIENT_SECRET?.trim(),
      });
    }
    const asset = assets.get(pathname);
    if (asset && req.method === "GET") return new Response(Bun.file(asset), {
      headers: { "Cache-Control": "no-cache", "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://api.github.com; base-uri 'none'" },
    });
    return new Response("Not found", { status: 404 });
  },
});
console.log(server.url.href);
