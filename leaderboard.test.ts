import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import {
  bloodType,
  handleLeaderboardApi,
  percentText,
  validateCheck,
  type LeaderboardDb,
  type LeaderboardPayload,
} from "./leaderboard";

function memoryDb(): LeaderboardDb {
  const sqlite = new Database(":memory:");
  return {
    exec: async (sql) => { sqlite.exec(sql); },
    all: async <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as T[],
    run: async (sql, ...params) => { sqlite.prepare(sql).run(...params); },
  };
}

function post(body: unknown, headers: Record<string, string> = {}) {
  return new Request("https://blood.designxdevelop.com/api/checks", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function getBoard(
  db: LeaderboardDb,
  query = "",
): Promise<LeaderboardPayload> {
  const response = await handleLeaderboardApi(
    new Request(`https://blood.designxdevelop.com/api/leaderboard${query ? `?${query}` : ""}`),
    db,
  );
  expect(response.status).toBe(200);
  return await response.json() as LeaderboardPayload;
}

test("validates and normalizes public GitHub repositories and byte counts", () => {
  expect(validateCheck({ repo: "Owner/Repo", bloodBytes: 5, totalBytes: 10 })).toEqual({
    repo: "Owner/Repo",
    repoKey: "owner/repo",
    bloodBytes: 5,
    totalBytes: 10,
  });
  for (const bad of [
    null,
    [],
    { repo: "not-a-repo", bloodBytes: 0, totalBytes: 1 },
    { repo: "a/b/c", bloodBytes: 0, totalBytes: 1 },
    { repo: "-bad/repo", bloodBytes: 0, totalBytes: 1 },
    { repo: "owner/..", bloodBytes: 0, totalBytes: 1 },
    { repo: "owner/repo", bloodBytes: -1, totalBytes: 10 },
    { repo: "owner/repo", bloodBytes: 1.5, totalBytes: 10 },
    { repo: "owner/repo", bloodBytes: 0, totalBytes: 0 },
    { repo: "owner/repo", bloodBytes: 11, totalBytes: 10 },
    { repo: "owner/repo", bloodBytes: 0, totalBytes: Number.MAX_SAFE_INTEGER },
  ]) {
    expect(() => validateCheck(bad)).toThrow();
  }
});

test("percent and blood type formatting match the Blood result", () => {
  expect(percentText(0, 0)).toBe("n/a");
  expect(percentText(0, 100)).toBe("0%");
  expect(percentText(1, 100000)).toBe("<0.01%");
  expect(percentText(1, 3)).toBe("33.33%");
  expect(percentText(1, 8)).toBe("12.5%");
  expect(percentText(1, 2000)).toBe("0.05%");
  expect(percentText(99999, 100000)).toBe(">99.99%");
  expect(percentText(1, 1)).toBe("100%");
  expect(bloodType(0, 100)).toBe("O−");
  expect(bloodType(1, 101)).toBe("O+");
  expect(bloodType(1, 100)).toBe("A−");
  expect(bloodType(10, 100)).toBe("A+");
  expect(bloodType(25, 100)).toBe("B−");
  expect(bloodType(50, 100)).toBe("B+");
  expect(bloodType(75, 100)).toBe("AB−");
  expect(bloodType(100, 100)).toBe("AB+");
});

test("checks increment per repo and keep the highest percentage", async () => {
  const db = memoryDb();
  const checks = [
    ["a/one", 1, 2],
    ["a/one", 1, 5],
    ["b/two", 0, 100],
    ["c/three", 3, 4],
    ["d/four", 1, 2],
    ["A/One", 4, 5],
  ] as const;
  for (const [repo, bloodBytes, totalBytes] of checks) {
    const response = await handleLeaderboardApi(post({ repo, bloodBytes, totalBytes }), db);
    expect(response.status).toBe(201);
  }

  const board = await getBoard(db);
  expect(board.repos).toBe(4);
  expect(board.checks).toBe(6);
  expect(board.sort).toBe("percent");
  expect(board.page).toBe(1);
  expect(board.pageSize).toBe(10);
  expect(board.totalPages).toBe(1);
  expect(board.entries.map((entry) => entry.repo)).toEqual([
    "A/One",
    "c/three",
    "d/four",
    "b/two",
  ]);
  expect(board.entries[0]).toMatchObject({
    checks: 3,
    bloodBytes: 4,
    totalBytes: 5,
    percent: "80%",
    bloodType: "AB−",
  });

  const byChecks = await getBoard(db, "sort=checks");
  expect(byChecks.sort).toBe("checks");
  expect(byChecks.entries.map((entry) => entry.repo)).toEqual([
    "A/One",
    "c/three",
    "d/four",
    "b/two",
  ]);
  expect(byChecks.entries[0].checks).toBe(3);

  // Paginates cleanly across pages and clamps out-of-range page numbers
  const page1 = await getBoard(db, "sort=percent&page=1&pageSize=2");
  expect(page1.page).toBe(1);
  expect(page1.pageSize).toBe(2);
  expect(page1.totalPages).toBe(2);
  expect(page1.entries.map((entry) => entry.repo)).toEqual(["A/One", "c/three"]);

  const page2 = await getBoard(db, "sort=percent&page=2&pageSize=2");
  expect(page2.page).toBe(2);
  expect(page2.entries.map((entry) => entry.repo)).toEqual(["d/four", "b/two"]);

  const clamped = await getBoard(db, "sort=percent&page=99&pageSize=2");
  expect(clamped.page).toBe(2);
  expect(clamped.entries.map((entry) => entry.repo)).toEqual(["d/four", "b/two"]);
});

test("the board is empty before any tests", async () => {
  const board = await getBoard(memoryDb());
  expect(board).toEqual({
    repos: 0,
    checks: 0,
    sort: "percent",
    page: 1,
    pageSize: 10,
    totalPages: 1,
    entries: [],
  });
});

test("the check endpoint accepts same-origin JSON only and reports bad input", async () => {
  const db = memoryDb();
  const wrongOrigin = await handleLeaderboardApi(
    post({ repo: "a/b", bloodBytes: 1, totalBytes: 2 }, { origin: "https://evil.example" }),
    db,
  );
  expect(wrongOrigin.status).toBe(403);

  const crossSite = await handleLeaderboardApi(
    post({ repo: "a/b", bloodBytes: 1, totalBytes: 2 }, { "sec-fetch-site": "cross-site" }),
    db,
  );
  expect(crossSite.status).toBe(403);

  const wrongType = await handleLeaderboardApi(
    new Request("https://blood.designxdevelop.com/api/checks", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ repo: "a/b", bloodBytes: 1, totalBytes: 2 }),
    }),
    db,
  );
  expect(wrongType.status).toBe(415);

  const badJson = await handleLeaderboardApi(post("{nope"), db);
  expect(badJson.status).toBe(400);

  const badRepo = await handleLeaderboardApi(post({ repo: "bad", bloodBytes: 1, totalBytes: 2 }), db);
  expect(badRepo.status).toBe(400);

  const tooBig = await handleLeaderboardApi(post("x".repeat(2000)), db);
  expect(tooBig.status).toBe(413);

  const wrongMethod = await handleLeaderboardApi(
    new Request("https://blood.designxdevelop.com/api/checks"),
    db,
  );
  expect(wrongMethod.status).toBe(405);

  const missing = await handleLeaderboardApi(
    new Request("https://blood.designxdevelop.com/api/nope"),
    db,
  );
  expect(missing.status).toBe(404);

  expect((await getBoard(db)).checks).toBe(0);
});
