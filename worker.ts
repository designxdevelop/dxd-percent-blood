import { handleLeaderboardApi, type LeaderboardDb } from "./leaderboard";
import { handleApiRequest, type AuthEnv } from "./oauth";

type D1Prepared = {
  bind(...values: unknown[]): {
    all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
    run(): Promise<unknown>;
  };
};

type D1Database = {
  exec(sql: string): Promise<unknown>;
  prepare(sql: string): D1Prepared;
};

export interface WorkerEnv extends AuthEnv {
  ASSETS: { fetch(input: Request | URL | string, init?: RequestInit): Promise<Response> };
  DB: D1Database;
}

const adapters = new WeakMap<D1Database, LeaderboardDb>();

function dbFor(d1: D1Database): LeaderboardDb {
  let db = adapters.get(d1);
  if (!db) {
    db = {
      exec: (sql) => d1.exec(sql),
      all: async <T>(sql: string, ...params: unknown[]) =>
        (await d1.prepare(sql).bind(...params).all<T>()).results,
      run: (sql, ...params) => d1.prepare(sql).bind(...params).run(),
    };
    adapters.set(d1, db);
  }
  return db;
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const auth = await handleApiRequest(request, env);
    if (auth) return auth;
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return handleLeaderboardApi(request, dbFor(env.DB), {
        clientId: request.headers.get("cf-connecting-ip") ?? undefined,
        rateLimitSecret: env.SESSION_SECRET?.trim() || env.GITHUB_CLIENT_SECRET?.trim(),
      });
    }
    return env.ASSETS.fetch(request);
  },
};
