export type Check = {
  repo: string;
  repoKey: string;
  bloodBytes: number;
  totalBytes: number;
};

export type LeaderboardSort = "percent" | "checks";

export type LeaderboardEntry = {
  repo: string;
  checks: number;
  bloodBytes: number;
  totalBytes: number;
  percent: string;
  bloodType: string;
};

export type LeaderboardPayload = {
  repos: number;
  checks: number;
  sort: LeaderboardSort;
  page: number;
  pageSize: number;
  totalPages: number;
  entries: LeaderboardEntry[];
};

export const DEFAULT_PAGE_SIZE = 10;
export const MAX_PAGE_SIZE = 25;

export interface LeaderboardDb {
  exec(sql: string): Promise<unknown>;
  all<T>(sql: string, ...params: unknown[]): Promise<T[]>;
  run(sql: string, ...params: unknown[]): Promise<unknown>;
}

type RepoRow = {
  repo: string;
  checks: number;
  bestBloodBytes: number;
  bestTotalBytes: number;
};

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

// Keep each D1 exec() statement on a single line.
export const LEADERBOARD_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS repos (repo_key TEXT PRIMARY KEY, repo TEXT NOT NULL, checks INTEGER NOT NULL DEFAULT 0, best_blood_bytes INTEGER NOT NULL, best_total_bytes INTEGER NOT NULL, best_percent REAL NOT NULL, last_checked_at INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS repos_checks ON repos (checks DESC)",
  "CREATE INDEX IF NOT EXISTS repos_percent ON repos (best_percent DESC)",
];

const UPSERT_CHECK = `
INSERT INTO repos (repo_key, repo, checks, best_blood_bytes, best_total_bytes, best_percent, last_checked_at)
VALUES (?, ?, 1, ?, ?, ?, ?)
ON CONFLICT(repo_key) DO UPDATE SET
  repo = excluded.repo,
  checks = repos.checks + 1,
  best_blood_bytes = CASE WHEN excluded.best_percent > repos.best_percent THEN excluded.best_blood_bytes ELSE repos.best_blood_bytes END,
  best_total_bytes = CASE WHEN excluded.best_percent > repos.best_percent THEN excluded.best_total_bytes ELSE repos.best_total_bytes END,
  best_percent = CASE WHEN excluded.best_percent > repos.best_percent THEN excluded.best_percent ELSE repos.best_percent END,
  last_checked_at = excluded.last_checked_at
`;

const SELECT_REPOS = `
SELECT repo, checks, best_blood_bytes AS bestBloodBytes, best_total_bytes AS bestTotalBytes
FROM repos
WHERE best_total_bytes > 0
`;

const ready = new WeakMap<LeaderboardDb, Promise<void>>();

function ensureSchema(db: LeaderboardDb): Promise<void> {
  let pending = ready.get(db);
  if (!pending) {
    pending = (async () => {
      for (const statement of LEADERBOARD_SCHEMA) await db.exec(statement);
    })().catch((err) => {
      ready.delete(db);
      throw err;
    });
    ready.set(db, pending);
  }
  return pending;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateCheck(value: unknown): Check {
  if (!isRecord(value)) throw new Error("Expected a JSON object.");
  const repo = typeof value.repo === "string" ? value.repo.trim() : "";
  const parts = repo.split("/");
  if (parts.length !== 2) throw new Error("Enter a public GitHub repository as owner/repo.");
  const [owner, name] = parts;
  if (!OWNER_RE.test(owner) || !REPO_RE.test(name) || name === "." || name === "..") {
    throw new Error("Enter a public GitHub repository as owner/repo.");
  }
  const { bloodBytes, totalBytes } = value;
  if (typeof bloodBytes !== "number" || !Number.isSafeInteger(bloodBytes) || bloodBytes < 0) {
    throw new Error("Invalid blood byte count.");
  }
  if (typeof totalBytes !== "number" || !Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
    throw new Error("Invalid source byte count.");
  }
  if (bloodBytes > totalBytes) throw new Error("Blood bytes cannot exceed source bytes.");
  // Keep the integer threshold checks used for blood types exact.
  if (totalBytes > Math.floor(Number.MAX_SAFE_INTEGER / 100)) throw new Error("Repository is too large to score.");
  const slug = `${owner}/${name}`;
  return { repo: slug, repoKey: slug.toLowerCase(), bloodBytes, totalBytes };
}

// Mirrors app/analysis.blood so the board and the result use the same rounding.
export function percentText(blood: number, total: number): string {
  if (total === 0) return "n/a";
  if (blood === 0) return "0%";
  if (blood === total) return "100%";
  const n = Math.floor((blood * 10000 + Math.floor(total / 2)) / total);
  if (n === 0) return "<0.01%";
  if (n >= 10000) return ">99.99%";
  const whole = Math.floor(n / 100);
  const fraction = n % 100;
  if (fraction === 0) return `${whole}%`;
  if (fraction < 10) return `${whole}.0${fraction}%`;
  if (fraction % 10 === 0) return `${whole}.${Math.floor(fraction / 10)}%`;
  return `${whole}.${fraction}%`;
}

// Mirrors app/analysis.blood blood types and exact thresholds.
export function bloodType(blood: number, total: number): string {
  if (blood === 0) return "O−";
  if (blood * 100 < total) return "O+";
  if (blood * 10 < total) return "A−";
  if (blood * 4 < total) return "A+";
  if (blood * 2 < total) return "B−";
  if (blood * 4 < total * 3) return "B+";
  if (blood < total) return "AB−";
  return "AB+";
}

async function recordCheck(db: LeaderboardDb, check: Check, now = Date.now()): Promise<void> {
  const percent = (check.bloodBytes / check.totalBytes) * 100;
  await db.run(
    UPSERT_CHECK,
    check.repoKey,
    check.repo,
    check.bloodBytes,
    check.totalBytes,
    percent,
    now,
  );
}

function toEntry(row: RepoRow): LeaderboardEntry {
  const bloodBytes = Number(row.bestBloodBytes);
  const totalBytes = Number(row.bestTotalBytes);
  return {
    repo: row.repo,
    checks: Number(row.checks),
    bloodBytes,
    totalBytes,
    percent: percentText(bloodBytes, totalBytes),
    bloodType: bloodType(bloodBytes, totalBytes),
  };
}

export async function readLeaderboard(
  db: LeaderboardDb,
  options: { sort?: LeaderboardSort; page?: number; pageSize?: number } = {},
): Promise<LeaderboardPayload> {
  const sort: LeaderboardSort = options.sort === "checks" ? "checks" : "percent";
  const rawPageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, Math.floor(Number.isFinite(rawPageSize) ? rawPageSize : DEFAULT_PAGE_SIZE)));
  const rawPage = options.page ?? 1;
  const requestedPage = Math.max(1, Math.floor(Number.isFinite(rawPage) ? rawPage : 1));

  const statsRows = await db.all<{ repos: number; checks: number }>(
    "SELECT COUNT(*) AS repos, COALESCE(SUM(checks), 0) AS checks FROM repos WHERE best_total_bytes > 0",
  );
  const stats = statsRows[0] ?? { repos: 0, checks: 0 };
  const repos = Number(stats.repos);
  const checks = Number(stats.checks);
  const totalPages = repos === 0 ? 1 : Math.ceil(repos / pageSize);
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  const orderBy = sort === "checks"
    ? "checks DESC, best_percent DESC, repo_key ASC"
    : "best_percent DESC, checks DESC, repo_key ASC";
  const rows = repos === 0
    ? []
    : await db.all<RepoRow>(
      `${SELECT_REPOS} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
      pageSize,
      offset,
    );

  return {
    repos,
    checks,
    sort,
    page,
    pageSize,
    totalPages,
    entries: rows.map(toEntry),
  };
}

const HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
};

function json(data: unknown, status = 200, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...HEADERS, ...extra } });
}

export async function handleLeaderboardApi(request: Request, db: LeaderboardDb): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/api/leaderboard" && path !== "/api/checks") {
    return json({ error: "Not found." }, 404);
  }
  try {
    await ensureSchema(db);
    if (path === "/api/leaderboard") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return json({ error: "Method not allowed." }, 405, { Allow: "GET, HEAD" });
      }
      const sortParam = url.searchParams.get("sort");
      const sort: LeaderboardSort = sortParam === "checks" ? "checks" : "percent";
      const pageParam = Number(url.searchParams.get("page") ?? "1");
      const pageSizeParam = Number(url.searchParams.get("pageSize") ?? String(DEFAULT_PAGE_SIZE));
      const payload = await readLeaderboard(db, {
        sort,
        page: Number.isFinite(pageParam) ? pageParam : 1,
        pageSize: Number.isFinite(pageSizeParam) ? pageSizeParam : DEFAULT_PAGE_SIZE,
      });
      if (request.method === "HEAD") {
        return new Response(null, { status: 200, headers: HEADERS });
      }
      return json(payload);
    }

    if (request.method !== "POST") {
      return json({ error: "Method not allowed." }, 405, { Allow: "POST" });
    }
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) {
      return json({ error: "Cross-origin checks are not allowed." }, 403);
    }
    const fetchSite = request.headers.get("sec-fetch-site");
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      return json({ error: "Cross-origin checks are not allowed." }, 403);
    }
    const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
    if (!contentType.startsWith("application/json")) {
      return json({ error: "Expected application/json." }, 415);
    }
    const text = await request.text();
    if (text.length > 1024) return json({ error: "Request too large." }, 413);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return json({ error: "Expected JSON." }, 400);
    }
    let check: Check;
    try {
      check = validateCheck(body);
    } catch (err) {
      return json({ error: err instanceof Error ? err.message : "Invalid check." }, 400);
    }
    await recordCheck(db, check);
    return json({ ok: true, repo: check.repo }, 201);
  } catch (err) {
    console.error("leaderboard error", err);
    return json({ error: "Leaderboard unavailable." }, 500);
  }
}
