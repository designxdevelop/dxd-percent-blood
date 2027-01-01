import { analyze, RepoError } from "./github";
import type {} from "./analytics";

type AnalysisResult = Awaited<ReturnType<typeof analyze>>;
type Completed = { repo: string; bloodBytes: number; totalBytes: number };
export type RateLimitNotice = {
  repo: string;
  scope: "repo" | "client";
  retryAfter: number;
  message?: string;
};

const DEFAULT_REPO_COOLDOWN_MS = 10 * 60 * 1000;

const samples = new Map<string, { expires: number; value: AnalysisResult }>();
const repoCooldowns = new Map<string, number>();
const inFlightChecks = new Set<string>();
let clientCooldownUntil = 0;

function emitRateLimited(detail: RateLimitNotice) {
  window.dispatchEvent(new CustomEvent<RateLimitNotice>("blood:leaderboard-rate-limited", { detail }));
}

function setRepoCooldown(repoKey: string, expiresAt: number) {
  repoCooldowns.delete(repoKey);
  if (repoCooldowns.size >= 64) {
    const oldest = repoCooldowns.keys().next().value;
    if (oldest !== undefined) repoCooldowns.delete(oldest);
  }
  repoCooldowns.set(repoKey, expiresAt);
}

async function recordCheck(check: Completed): Promise<void> {
  const now = Date.now();
  const repoKey = check.repo.toLowerCase();

  const repoUntil = repoCooldowns.get(repoKey) ?? 0;
  if (repoUntil > now) {
    emitRateLimited({
      repo: check.repo,
      scope: "repo",
      retryAfter: Math.max(1, Math.ceil((repoUntil - now) / 1000)),
    });
    return;
  }

  if (clientCooldownUntil > now) {
    emitRateLimited({
      repo: check.repo,
      scope: "client",
      retryAfter: Math.max(1, Math.ceil((clientCooldownUntil - now) / 1000)),
    });
    return;
  }

  if (inFlightChecks.has(repoKey)) return;
  inFlightChecks.add(repoKey);

  try {
    const response = await fetch("/api/checks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(check),
    });
    if (response.ok) {
      let cooldownMs = DEFAULT_REPO_COOLDOWN_MS;
      try {
        const body = (await response.json()) as { cooldownSeconds?: unknown };
        if (
          typeof body?.cooldownSeconds === "number" &&
          Number.isFinite(body.cooldownSeconds) &&
          body.cooldownSeconds > 0
        ) {
          cooldownMs = body.cooldownSeconds * 1000;
        }
      } catch {
        // Fall back to default cooldown.
      }
      setRepoCooldown(repoKey, Date.now() + cooldownMs);
      window.dispatchEvent(new Event("blood:leaderboard-updated"));
      return;
    }
    if (response.status === 429) {
      let body: { error?: unknown; retryAfter?: unknown; scope?: unknown } | null = null;
      try {
        body = (await response.json()) as { error?: unknown; retryAfter?: unknown; scope?: unknown };
      } catch {
        body = null;
      }
      const headerRetry = Number(response.headers.get("retry-after"));
      const bodyRetry = typeof body?.retryAfter === "number" ? body.retryAfter : NaN;
      const retryAfter = Math.max(
        1,
        Math.ceil(
          Number.isFinite(bodyRetry) && bodyRetry > 0
            ? bodyRetry
            : Number.isFinite(headerRetry) && headerRetry > 0
              ? headerRetry
              : 60,
        ),
      );
      const scope: "repo" | "client" = body?.scope === "client" ? "client" : "repo";
      const until = Date.now() + retryAfter * 1000;
      if (scope === "client") {
        clientCooldownUntil = Math.max(clientCooldownUntil, until);
      } else {
        setRepoCooldown(repoKey, until);
      }
      emitRateLimited({
        repo: check.repo,
        scope,
        retryAfter,
        message: typeof body?.error === "string" ? body.error : undefined,
      });
    }
  } catch {
    // Non-fatal: the Blood result is already displayed.
  } finally {
    inFlightChecks.delete(repoKey);
  }
}

function cacheKey(input: string): string {
  const cleaned = input
    .trim()
    .replace(/^https:\/\/github\.com\//i, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "");
  return cleaned.toLowerCase();
}

async function analyzeViaServer(input: string): Promise<AnalysisResult> {
  const res = await fetch(`/api/analyze?repo=${encodeURIComponent(input)}`, {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  if (!res.ok) {
    const msg = typeof body?.error === "string" && body.error
      ? body.error
      : "GitHub could not complete the request.";
    throw new RepoError(res.status, msg);
  }
  if (
    !body ||
    typeof body.repo !== "string" ||
    typeof body.branch !== "string" ||
    typeof body.bloodBytes !== "number" ||
    typeof body.totalBytes !== "number" ||
    typeof body.bloodFiles !== "number" ||
    typeof body.totalFiles !== "number"
  ) {
    throw new RepoError(502, "GitHub returned an unreadable response.");
  }
  return {
    repo: body.repo,
    branch: body.branch,
    bloodBytes: body.bloodBytes,
    totalBytes: body.totalBytes,
    bloodFiles: body.bloodFiles,
    totalFiles: body.totalFiles,
  };
}

async function cachedRun(input: string, authed: boolean, onExpired: () => void): Promise<AnalysisResult> {
  const key = cacheKey(input);
  const now = Date.now();
  const hit = samples.get(key);
  if (hit && hit.expires > now) return hit.value;

  let value: AnalysisResult;
  if (authed) {
    try {
      value = await analyzeViaServer(input);
    } catch (err) {
      if (err instanceof RepoError && err.status === 401) {
        onExpired();
        value = await analyze(input);
      } else {
        throw err;
      }
    }
  } else {
    value = await analyze(input);
  }

  samples.delete(key);
  if (samples.size >= 32) samples.delete(samples.keys().next().value!);
  samples.set(key, { value, expires: Date.now() + 300_000 });
  return value;
}

// One blood-web hook per pending sample. Signed-out checks use the visitor's IP quota;
// checked-in sessions use their GitHub OAuth quota through /api/analyze.
export default {
  async mounted(el: HTMLElement, ctx: { push(event: string, data: string): void }) {
    let data: string;
    let completed: Completed | undefined;
    const rawSource = el.dataset.source;
    const source = rawSource === "example" || rawSource === "picker" ? rawSource : "manual";
    const authed = el.dataset.authed === "yes";
    const start = performance.now();
    window.captureBlood?.({ name: "blood_test_started", source });
    try {
      const r = await cachedRun(el.dataset.repo ?? "", authed, () => {
        if (el.isConnected) ctx.push("expired", "");
      });
      data = [200, r.bloodBytes, r.totalBytes, r.bloodFiles, r.totalFiles, r.repo, r.branch].join("\n");
      const ms = performance.now() - start;
      if (r.totalBytes === 0) {
        window.captureBlood?.({ name: "blood_test_failed", source, status: 204, ms });
      } else {
        const result = r.bloodBytes === 0 ? "zero" : r.bloodBytes === r.totalBytes ? "pure" : "mixed";
        window.captureBlood?.({ name: "blood_test_completed", source, result, ms });
        completed = { repo: r.repo, bloodBytes: r.bloodBytes, totalBytes: r.totalBytes };
      }
    } catch (e) {
      data = e instanceof RepoError ? `${e.status}\n${e.message}` : "500\nSample lost. Try again.";
      window.captureBlood?.({
        name: "blood_test_failed",
        source,
        status: e instanceof RepoError ? e.status : 500,
        ms: performance.now() - start,
      });
    }
    if (el.isConnected) ctx.push("sample", data);
    if (completed) void recordCheck(completed);
  },
};
