import { score } from "./score";

export class RepoError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "RepoError";
    this.status = status;
  }
}

type Fetcher = typeof fetch;

type TreeFile = { path: string; type: string; mode: string; size?: number };

const API_ORIGIN = "https://api.github.com";
const DEFAULT_TIMEOUT_MS = 15_000;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;

export type AnalyzeOptions = {
  token?: string;
  userAgent?: string;
  requirePublic?: boolean;
};

export type PublicRepo = {
  fullName: string;
  owner: string;
  name: string;
  language: string | null;
  pushedAt: string | null;
  fork: boolean;
};

type RequestOptions = {
  token?: string;
  userAgent?: string;
};

function badInput(): RepoError {
  return new RepoError(400, "Enter a public GitHub repository as owner/repo or https://github.com/owner/repo.");
}

function validOwner(owner: string): boolean {
  return OWNER_RE.test(owner);
}

function validRepo(repo: string): boolean {
  return REPO_RE.test(repo) && repo !== "." && repo !== "..";
}

function parseTarget(input: string): { owner: string; repo: string } {
  if (typeof input !== "string") throw badInput();
  if (/[\u0000-\u001f\u007f]/.test(input)) throw badInput();
  const raw = input.trim();
  if (!raw || raw.length > 512 || /[\s\\]/.test(raw)) throw badInput();

  let owner: string;
  let repo: string;

  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) || raw.startsWith("//")) {
    const authority = raw.match(/^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/)?.[1];
    if (!authority || authority.toLowerCase() !== "github.com") throw badInput();
    // Reject extra segments before URL normalizes /../ or encoded dot segments.
    if (!/^https:\/\/github\.com\/[^/?#]+\/[^/?#]+\/?(?:[?#]|$)/i.test(raw)) throw badInput();
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw badInput();
    }
    if (url.protocol !== "https:" || url.hostname !== "github.com" || url.port) throw badInput();
    if (url.username || url.password) throw badInput();
    const segments = url.pathname.split("/");
    // Allow one trailing slash only.
    if (segments[0] !== "") throw badInput();
    let rest = segments.slice(1);
    if (rest.length && rest[rest.length - 1] === "") rest = rest.slice(0, -1);
    if (rest.length !== 2) throw badInput();
    let decoded: string[];
    try {
      decoded = rest.map((part) => decodeURIComponent(part));
    } catch {
      throw badInput();
    }
    if (decoded.some((part) => !part || part === "." || part === ".." || part.includes("/") || part.includes("\\"))) {
      throw badInput();
    }
    [owner, repo] = decoded;
  } else {
    if (raw.includes("://") || raw.includes("\\")) throw badInput();
    const parts = raw.split("/");
    if (parts.length !== 2) throw badInput();
    [owner, repo] = parts;
  }

  if (repo.endsWith(".git")) repo = repo.slice(0, -4);
  if (!validOwner(owner) || !validRepo(repo)) throw badInput();
  return { owner, repo };
}

function upstreamError(): RepoError {
  return new RepoError(502, "GitHub could not complete the request.");
}

function checkResponse(res: Response): void {
  if (!res || typeof res !== "object") throw upstreamError();
  const type = (res as Response).type;
  const status = res.status;
  if (type === "opaqueredirect" || res.redirected || (typeof status === "number" && status >= 300 && status < 400)) {
    throw new RepoError(502, "GitHub returned an unexpected redirect.");
  }
  const headers = res.headers;
  if (headers && typeof headers.get === "function" && headers.get("location")) {
    throw new RepoError(502, "GitHub returned an unexpected redirect.");
  }
  const finalUrl = typeof res.url === "string" ? res.url : "";
  if (finalUrl) {
    let parsed: URL;
    try {
      parsed = new URL(finalUrl);
    } catch {
      throw new RepoError(502, "GitHub returned an unexpected redirect.");
    }
    if (parsed.protocol !== "https:" || parsed.hostname !== "api.github.com" || parsed.port) {
      throw new RepoError(502, "GitHub returned an unexpected redirect.");
    }
  }
}

async function requestJson(
  url: string,
  fetcher: Fetcher,
  timeoutMs: number,
  options: RequestOptions = {},
): Promise<unknown> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw upstreamError();
  }
  if (parsed.origin !== API_ORIGIN || parsed.protocol !== "https:" || parsed.hostname !== "api.github.com") {
    throw upstreamError();
  }
  if (typeof fetcher !== "function") throw upstreamError();

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
  };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  if (options.userAgent) headers["User-Agent"] = options.userAgent;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new RepoError(504, "GitHub took too long to respond. Please try again."));
    }, Math.max(1, timeoutMs));
  });

  try {
    let res: Response;
    try {
      res = await Promise.race([
        fetcher(url, {
          method: "GET",
          headers,
          redirect: "manual",
          credentials: "omit",
          signal: controller.signal,
        }),
        timeout,
      ]);
    } catch (err) {
      if (err instanceof RepoError) throw err;
      if (timedOut || controller.signal.aborted) {
        throw new RepoError(504, "GitHub took too long to respond. Please try again.");
      }
      throw new RepoError(502, "Could not reach GitHub. Please try again.");
    }

    checkResponse(res);

    let text: string;
    try {
      text = await Promise.race([res.text(), timeout]);
    } catch (err) {
      if (err instanceof RepoError) throw err;
      if (timedOut || controller.signal.aborted) {
        throw new RepoError(504, "GitHub took too long to respond. Please try again.");
      }
      throw upstreamError();
    }

    if (!res.ok) {
      if (res.status === 409 && url.includes("/git/trees/") && /repository is empty/i.test(text)) {
        return { tree: [], truncated: false };
      }
      const resHeaders = res.headers;
      const remaining = resHeaders && typeof resHeaders.get === "function" ? resHeaders.get("x-ratelimit-remaining") : null;
      const retryAfter = resHeaders && typeof resHeaders.get === "function" ? resHeaders.get("retry-after") : null;
      const rateLimited =
        res.status === 429 ||
        remaining === "0" ||
        (res.status === 403 && (retryAfter !== null || /rate\s*limit/i.test(text)));
      if (rateLimited) {
        const reset = Number(resHeaders.get("x-ratelimit-reset")) * 1000;
        const retry = Number(retryAfter) > 0 ? Date.now() + Number(retryAfter) * 1000 : reset;
        const when = retry > Date.now() && Number.isFinite(retry)
          ? `after ${new Date(retry).toLocaleTimeString()}` : "later";
        throw new RepoError(429, `GitHub's rate limit was reached for this network. Try again ${when}.`);
      }
      if (res.status === 404 || res.status === 451) {
        throw new RepoError(404, "Repository not found or is not public.");
      }
      if (res.status === 401 && options.token) {
        throw new RepoError(401, "GitHub check-in expired. Check in again.");
      }
      if (res.status === 401 || res.status === 403) {
        throw new RepoError(403, "Repository is not accessible.");
      }
      throw new RepoError(502, "GitHub could not complete the request.");
    }

    try {
      return JSON.parse(text);
    } catch {
      throw new RepoError(502, "GitHub returned an unreadable response.");
    }
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Per-tab, bounded cache. Retain only successful totals, never trees or URL parameters. */
export function cachedAnalyzer(fetcher: Fetcher = fetch, now = Date.now) {
  const samples = new Map<string, { expires: number; value: Awaited<ReturnType<typeof analyze>> }>();
  return async (input: string) => {
    const { owner, repo } = parseTarget(input);
    const key = `${owner}/${repo}`.toLowerCase();
    const hit = samples.get(key);
    if (hit && hit.expires > now()) return hit.value;
    const value = await analyze(input, fetcher);
    samples.delete(key);
    if (samples.size >= 32) samples.delete(samples.keys().next().value!);
    samples.set(key, { value, expires: now() + 300_000 });
    return value;
  };
}

export async function fetchAuthenticatedUser(
  token: string,
  fetcher: Fetcher = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<{ login: string }> {
  const data = await requestJson(`${API_ORIGIN}/user`, fetcher, timeoutMs, {
    token,
    userAgent: "percent-blood",
  });
  if (!isRecord(data) || typeof data.login !== "string" || !validOwner(data.login)) {
    throw new RepoError(502, "GitHub returned an unreadable response.");
  }
  return { login: data.login };
}

function parsePublicRepos(data: unknown): PublicRepo[] {
  if (!Array.isArray(data)) {
    throw new RepoError(502, "GitHub returned an unreadable response.");
  }
  const repos: PublicRepo[] = [];
  for (const item of data) {
    if (!isRecord(item)) continue;
    if (item.private === true) continue;
    const ownerObj = isRecord(item.owner) ? item.owner : null;
    const owner = ownerObj && typeof ownerObj.login === "string" ? ownerObj.login : "";
    const name = typeof item.name === "string" ? item.name : "";
    if (!validOwner(owner) || !validRepo(name)) continue;
    const language = typeof item.language === "string" && item.language.length <= 64 ? item.language : null;
    const pushedAt = typeof item.pushed_at === "string" ? item.pushed_at : null;
    repos.push({
      fullName: `${owner}/${name}`,
      owner,
      name,
      language,
      pushedAt,
      fork: item.fork === true,
    });
  }
  return repos;
}

const MAX_ORGS = 20;

export async function listUserPublicRepos(
  token: string,
  fetcher: Fetcher = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<PublicRepo[]> {
  const reqOpts: RequestOptions = { token, userAgent: "percent-blood" };
  const userReposUrl = `${API_ORIGIN}/user/repos?visibility=public&affiliation=owner,collaborator,organization_member&sort=pushed&per_page=100`;
  const userOrgsUrl = `${API_ORIGIN}/user/orgs?per_page=100`;

  const [userReposData, orgsResult] = await Promise.all([
    requestJson(userReposUrl, fetcher, timeoutMs, reqOpts),
    requestJson(userOrgsUrl, fetcher, timeoutMs, reqOpts).catch((err) => {
      if (err instanceof RepoError && err.status === 401) throw err;
      return [];
    }),
  ]);

  const byKey = new Map<string, PublicRepo>();
  for (const repo of parsePublicRepos(userReposData)) {
    byKey.set(repo.fullName.toLowerCase(), repo);
  }

  const orgLogins: string[] = [];
  if (Array.isArray(orgsResult)) {
    for (const item of orgsResult) {
      if (!isRecord(item) || typeof item.login !== "string") continue;
      if (!validOwner(item.login)) continue;
      if (!orgLogins.some((o) => o.toLowerCase() === item.login.toLowerCase())) {
        orgLogins.push(item.login);
      }
      if (orgLogins.length >= MAX_ORGS) break;
    }
  }

  if (orgLogins.length > 0) {
    const orgLists = await Promise.allSettled(
      orgLogins.map((org) =>
        requestJson(
          `${API_ORIGIN}/orgs/${encodeURIComponent(org)}/repos?type=public&sort=pushed&per_page=100`,
          fetcher,
          timeoutMs,
          reqOpts,
        ),
      ),
    );
    for (const result of orgLists) {
      if (result.status !== "fulfilled") continue;
      for (const repo of parsePublicRepos(result.value)) {
        const key = repo.fullName.toLowerCase();
        if (!byKey.has(key)) byKey.set(key, repo);
      }
    }
  }

  return Array.from(byKey.values()).sort((a, b) => {
    const ta = a.pushedAt ? Date.parse(a.pushedAt) : 0;
    const tb = b.pushedAt ? Date.parse(b.pushedAt) : 0;
    if (tb !== ta) return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
    return a.fullName.localeCompare(b.fullName);
  });
}

export async function analyze(
  input: string,
  fetcher: Fetcher = fetch,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  options: AnalyzeOptions = {},
): Promise<{
  repo: string;
  branch: string;
  bloodBytes: number;
  totalBytes: number;
  bloodFiles: number;
  totalFiles: number;
}> {
  const { owner, repo } = parseTarget(input);
  const slug = `${owner}/${repo}`;
  const repoUrl = `${API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const reqOpts: RequestOptions = { token: options.token, userAgent: options.userAgent };

  const meta = await requestJson(repoUrl, fetcher, timeoutMs, reqOpts);
  if (!isRecord(meta) || typeof meta.default_branch !== "string") {
    throw new RepoError(502, "GitHub returned an unreadable response.");
  }
  if (options.requirePublic && meta.private === true) {
    throw new RepoError(404, "Repository not found or is not public.");
  }
  const branch = meta.default_branch;
  if (!branch || branch.length > 255 || /[\u0000-\u001f\u007f]/.test(branch)) {
    throw new RepoError(502, "GitHub returned an unreadable response.");
  }

  const treeUrl = `${repoUrl}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
  const treeData = await requestJson(treeUrl, fetcher, timeoutMs, reqOpts);
  if (!isRecord(treeData) || !Array.isArray(treeData.tree)) {
    throw new RepoError(502, "GitHub returned an unreadable response.");
  }
  if (treeData.truncated === true) {
    throw new RepoError(422, "Repository is too large to analyze completely.");
  }
  if (treeData.truncated !== false) throw upstreamError();

  const files: TreeFile[] = [];
  for (const entry of treeData.tree) {
    if (!isRecord(entry)) throw new RepoError(502, "GitHub returned an unreadable response.");
    if (typeof entry.path !== "string" || typeof entry.type !== "string" || typeof entry.mode !== "string") {
      throw new RepoError(502, "GitHub returned an unreadable response.");
    }
    if (entry.type !== "blob") continue;
    const file: TreeFile = { path: entry.path, type: entry.type, mode: entry.mode };
    if (typeof entry.size !== "number" || !Number.isSafeInteger(entry.size) || entry.size < 0) throw upstreamError();
    file.size = entry.size;
    files.push(file);
  }

  return { repo: slug, branch, ...score(files) };
}
