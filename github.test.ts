import { beforeEach, describe, expect, test } from "bun:test";
import { analyze, cachedAnalyzer, fetchAuthenticatedUser, listUserPublicRepos, RepoError } from "./github";

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function makeFetcher(handler: Handler): typeof fetch {
  return (async (input: unknown, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function happyFetcher(
  meta: unknown,
  tree: unknown,
  extraHeaders: Record<string, string> = {},
): typeof fetch {
  return makeFetcher((url) => {
    if (url.endsWith("/git/trees/" + encodeURIComponent((meta as any).default_branch) + "?recursive=1")) {
      return json(tree, 200, extraHeaders);
    }
    if (url === "https://api.github.com/repos/acme/widgets") return json(meta, 200, extraHeaders);
    throw new Error(`unexpected url ${url}`);
  });
}

const sampleMeta = { default_branch: "main" };
const sampleTree = {
  truncated: false,
  tree: [
    { path: "src", type: "tree", mode: "040000", sha: "1" },
    { path: "src/index.ts", type: "blob", mode: "100644", size: 120 },
    { path: "src/app.blood", type: "blob", mode: "100644", size: 80 },
    { path: "assets/logo.png", type: "blob", mode: "100644", size: 5000 },
    { path: "link", type: "blob", mode: "120000", size: 20 },
    { path: "sub", type: "commit", mode: "160000", sha: "2" },
  ],
};

async function expectRepoError(promise: Promise<unknown>, status: number, messagePart?: string) {
  try {
    await promise;
    throw new Error("expected RepoError");
  } catch (err) {
    expect(err).toBeInstanceOf(RepoError);
    expect(err).toBeInstanceOf(Error);
    const repoErr = err as InstanceType<typeof RepoError>;
    expect(repoErr.name).toBe("RepoError");
    expect(repoErr.status).toBe(status);
    expect(repoErr.message.length).toBeGreaterThan(0);
    if (messagePart) expect(repoErr.message.toLowerCase()).toContain(messagePart.toLowerCase());
    return repoErr;
  }
}

beforeEach(() => {
  calls = [];
});

describe("input parsing", () => {
  test("accepts github.com URLs, .git suffix, trailing slash and shorthand", async () => {
    for (const input of [
      "https://github.com/acme/widgets",
      "https://github.com/acme/widgets/",
      "https://github.com/acme/widgets.git",
      "https://github.com/acme/widgets.git/",
      "https://GitHub.com/acme/widgets",
      "https://github.com/acme/widgets?tab=readme-ov-file",
      "acme/widgets",
      " acme/widgets.git ",
    ]) {
      calls = [];
      const result = await analyze(input, happyFetcher(sampleMeta, sampleTree));
      expect(result.repo).toBe("acme/widgets");
      expect(calls.length).toBe(2);
    }
  });

  test("rejects unsafe or unsupported inputs without fetching", async () => {
    const inputs = [
      "",
      "   ",
      "acme",
      "acme/widgets/extra",
      "acme/widgets\n",
      "acme/wid gets",
      "/widgets",
      "acme/",
      ".git",
      "acme/..",
      "acme/.",
      "../acme/widgets",
      "-acme/widgets",
      "acme-/-widgets-",
      "a".repeat(40) + "/widgets",
      "git@github.com:acme/widgets.git",
      "http://github.com/acme/widgets",
      "https://evil.com/acme/widgets",
      "https://github.com.evil.com/acme/widgets",
      "https://evil.com/github.com/acme/widgets",
      "https://www.github.com/acme/widgets",
      "https://api.github.com/repos/acme/widgets",
      "https://raw.githubusercontent.com/acme/widgets/main/x",
      "https://user:pass@github.com/acme/widgets",
      "https://token@github.com/acme/widgets",
      "https://github.com:443/acme/widgets",
      "https://github.com/acme/widgets/tree/main",
      "https://github.com/acme/widgets/issues",
      "https://github.com/acme/widgets//",
      "https://github.com/acme/%2e%2e",
      "https://github.com/other/%2e%2e/acme/widgets",
      "https://github.com/acme/widgets%2Fextra",
      "https://github.com/acme%2Fwidgets/x",
      "//github.com/acme/widgets",
      "javascript:alert(1)",
      "file:///etc/passwd",
    ];
    const fetcher = makeFetcher(() => {
      throw new Error("should not fetch");
    });
    for (const input of inputs) {
      await expectRepoError(analyze(input, fetcher), 400);
    }
    expect(calls.length).toBe(0);
  });
});

describe("analysis", () => {
  test("reuses URL and shorthand results for five minutes", async () => {
    let clock = 0;
    const check = cachedAnalyzer(happyFetcher(sampleMeta, sampleTree), () => clock);
    const first = await check("acme/widgets");
    clock = 299999;
    expect(await check("https://github.com/Acme/Widgets.git")).toEqual(first);
    expect(calls.length).toBe(2);
    clock++;
    await check("acme/widgets");
    expect(calls.length).toBe(4);
  });

  test("never caches unsuccessful samples", async () => {
    const check = cachedAnalyzer(makeFetcher(() => json({}, 429)));
    await expectRepoError(check("acme/widgets"), 429);
    await expectRepoError(check("acme/widgets"), 429);
    expect(calls.length).toBe(2);
  });

  test("fetches default branch and recursive tree from fixed api.github.com without redirects", async () => {
    const fetcher = happyFetcher(
      { default_branch: "main" },
      { truncated: false, tree: [{ path: "a.txt", type: "blob", mode: "100644", size: 10 }] },
    );
    await analyze("https://github.com/acme/widgets", fetcher, 5000);

    expect(calls.map((c) => c.url)).toEqual([
      "https://api.github.com/repos/acme/widgets",
      "https://api.github.com/repos/acme/widgets/git/trees/main?recursive=1",
    ]);
    for (const call of calls) {
      expect(call.init.redirect).toBe("manual");
      expect(call.init.method).toBe("GET");
      expect(call.init.signal).toBeInstanceOf(AbortSignal);
      expect(new URL(call.url).origin).toBe("https://api.github.com");
      const headers = call.init.headers as Record<string, string>;
      expect(headers.Accept).toBe("application/vnd.github+json");
    }
  });

  test("scores blobs, excludes trees and submodules, and returns totals", async () => {
    const result = await analyze("acme/widgets", happyFetcher(sampleMeta, sampleTree));
    expect(result).toEqual({
      repo: "acme/widgets",
      branch: "main",
      bloodBytes: 80,
      totalBytes: 200,
      bloodFiles: 1,
      totalFiles: 2,
    });
  });

  test("treats an empty repository as zero totals", async () => {
    const result = await analyze("acme/widgets", happyFetcher({ default_branch: "trunk" }, { tree: [], truncated: false }));
    expect(result).toEqual({
      repo: "acme/widgets",
      branch: "trunk",
      bloodBytes: 0,
      totalBytes: 0,
      bloodFiles: 0,
      totalFiles: 0,
    });
  });

  test("encodes branch names so they cannot alter the request path or host", async () => {
    const fetcher = happyFetcher({ default_branch: "release/1.0 #beta" }, { tree: [], truncated: false });
    const result = await analyze("acme/widgets", fetcher);
    expect(result.branch).toBe("release/1.0 #beta");
    expect(calls[1].url).toBe(
      "https://api.github.com/repos/acme/widgets/git/trees/release%2F1.0%20%23beta?recursive=1",
    );
    expect(new URL(calls[1].url).hostname).toBe("api.github.com");
  });

  test("reports empty GitHub repositories without a first commit", async () => {
    const fetcher = makeFetcher(url => url.includes("/git/trees/")
      ? json({message:"Git Repository is empty."}, 409) : json(sampleMeta));
    expect((await analyze("acme/widgets", fetcher)).totalBytes).toBe(0);
  });

  test("rejects missing or invalid sizes", async () => {
    const tree = {
      truncated: false,
      tree: [
        { path: "small", type: "blob", mode: "100644" },
        { path: "negative", type: "blob", mode: "100644", size: -5 },
        { path: "ok", type: "blob", mode: "100644", size: 0 },
      ],
    };
    await expectRepoError(analyze("acme/widgets", happyFetcher(sampleMeta, tree)), 502);
  });
});

describe("errors", () => {
  test("maps missing or private repositories to a friendly 404", async () => {
    const fetcher = makeFetcher(() => json({ message: "Not Found" }, 404));
    const err = await expectRepoError(analyze("acme/widgets", fetcher), 404, "not found");
    expect(err.message).not.toContain("{");
  });

  test("maps rate limits to 429", async () => {
    for (const response of [
      () => json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0" }),
      () => json({ message: "rate limit" }, 429, { "retry-after": "60" }),
      () => json({ message: "secondary rate limit" }, 403),
      () => json({ message: "forbidden" }, 403, { "retry-after": "30" }),
    ]) {
      const err = await expectRepoError(analyze("acme/widgets", makeFetcher(response)), 429, "rate limit");
      expect(err.message).not.toContain("secondary");
    }
  });

  test("maps inaccessible repositories to 403", async () => {
    for (const status of [401, 403]) {
      const fetcher = makeFetcher(() => json({ message: "Forbidden secret details" }, status));
      const err = await expectRepoError(analyze("acme/widgets", fetcher), 403, "not accessible");
      expect(err.message).not.toContain("secret");
    }
  });

  test("maps upstream failures to a safe 502 without leaking body text", async () => {
    const fetcher = makeFetcher(() => new Response("internal secret stack trace", { status: 500 }));
    const err = await expectRepoError(analyze("acme/widgets", fetcher), 502);
    expect(err.message).not.toContain("secret");
  });

  test("rejects truncated trees", async () => {
    const fetcher = happyFetcher(sampleMeta, { truncated: true, tree: [] });
    await expectRepoError(analyze("acme/widgets", fetcher), 422, "too large");
  });

  test("rejects truncated trees even when entries are present", async () => {
    const fetcher = happyFetcher(sampleMeta, { truncated: true, tree: sampleTree.tree });
    await expectRepoError(analyze("acme/widgets", fetcher), 422);
  });

  test("rejects redirects and never follows them to another host", async () => {
    const redirect = makeFetcher(() => new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } }));
    await expectRepoError(analyze("acme/widgets", redirect), 502, "redirect");
    expect(calls.length).toBe(1);

    const movedResponse = json({ default_branch: "main" });
    Object.defineProperty(movedResponse, "url", { value: "https://evil.example/repos/acme/widgets" });
    const moved = makeFetcher(() => movedResponse);
    await expectRepoError(analyze("acme/widgets", moved), 502, "redirect");
    expect(calls.length).toBe(2);

    const flagged = json({ default_branch: "main" });
    Object.defineProperty(flagged, "redirected", { value: true });
    await expectRepoError(analyze("acme/widgets", makeFetcher(() => flagged)), 502, "redirect");
    expect(calls.length).toBe(3);
    expect(calls.every((c) => new URL(c.url).hostname === "api.github.com")).toBe(true);
  });

  test("rejects redirects on the tree request too", async () => {
    const fetcher = makeFetcher((url) => {
      if (url.endsWith("/git/trees/main?recursive=1")) {
        return new Response(null, { status: 301, headers: { location: "https://evil.example/" } });
      }
      return json(sampleMeta);
    });
    await expectRepoError(analyze("acme/widgets", fetcher), 502, "redirect");
    expect(calls.every((c) => new URL(c.url).hostname === "api.github.com")).toBe(true);
  });

  test("times out a hanging request with 504", async () => {
    const fetcher = makeFetcher((_url, init) => new Promise<Response>((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    }));
    await expectRepoError(analyze("acme/widgets", fetcher, 20), 504, "too long");
  });

  test("times out while reading the response body", async () => {
    const fake = {
      ok: true,
      status: 200,
      type: "basic",
      redirected: false,
      url: "https://api.github.com/repos/acme/widgets",
      headers: new Headers(),
      text: () => new Promise<string>(() => {}),
    } as unknown as Response;
    await expectRepoError(analyze("acme/widgets", makeFetcher(() => fake), 20), 504, "too long");
  });

  test("does not leave the abort signal triggered after a quick response", async () => {
    let signal: AbortSignal | undefined;
    const fetcher = makeFetcher((url, init) => {
      if (url === "https://api.github.com/repos/acme/widgets") {
        signal = init.signal ?? undefined;
        return json(sampleMeta);
      }
      return json({ tree: [], truncated: false });
    });
    await analyze("acme/widgets", fetcher, 5000);
    expect(signal?.aborted).toBe(false);
  });

  test("maps network failures and non-RepoError aborts to friendly errors", async () => {
    await expectRepoError(
      analyze("acme/widgets", makeFetcher(() => { throw new TypeError("fetch failed: connect ECONNREFUSED 1.2.3.4"); })),
      502,
      "reach github",
    );
    await expectRepoError(
      analyze("acme/widgets", makeFetcher(() => { throw new DOMException("aborted", "AbortError"); })),
      502,
      "reach github",
    );
  });

  test("maps unreadable or malformed GitHub responses to 502", async () => {
    await expectRepoError(
      analyze("acme/widgets", makeFetcher(() => new Response("<html>not json</html>", { status: 200 }))),
      502,
    );
    await expectRepoError(
      analyze("acme/widgets", makeFetcher(() => json({}, 200))),
      502,
    );
    await expectRepoError(
      analyze("acme/widgets", makeFetcher(() => json({ default_branch: "" }, 200))),
      502,
    );
    await expectRepoError(
      analyze("acme/widgets", makeFetcher(() => json({ default_branch: "main\nInjected: yes" }, 200))),
      502,
    );
    await expectRepoError(
      analyze("acme/widgets", makeFetcher((url) =>
        url.endsWith("?recursive=1") ? json({ default_branch: "main" }, 200) : json({ default_branch: "main" }, 200),
      )),
      502,
    );
    await expectRepoError(
      analyze("acme/widgets", happyFetcher(sampleMeta, { tree: "nope", truncated: false })),
      502,
    );
    await expectRepoError(
      analyze("acme/widgets", happyFetcher(sampleMeta, { tree: [null], truncated: false })),
      502,
    );
    await expectRepoError(
      analyze("acme/widgets", happyFetcher(sampleMeta, { tree: [{ path: "a", type: "blob", mode: 100644 }], truncated: false })),
      502,
    );
  });

  test("surfaces errors when the tree request is missing or rate limited", async () => {
    const notFound = makeFetcher((url) =>
      url.endsWith("?recursive=1") ? json({ message: "Not Found" }, 404) : json(sampleMeta),
    );
    await expectRepoError(analyze("acme/widgets", notFound), 404, "not found");

    const limited = makeFetcher((url) =>
      url.endsWith("?recursive=1")
        ? json({ message: "rate limit" }, 403, { "x-ratelimit-remaining": "0" })
        : json(sampleMeta),
    );
    await expectRepoError(analyze("acme/widgets", limited), 429, "rate limit");
    expect(calls.length).toBe(4);
  });

  test("supports authenticated public-only analysis and user repo listing", async () => {
    const privateFetcher = makeFetcher(() => json({ default_branch: "main", private: true }));
    await expectRepoError(
      analyze("acme/widgets", privateFetcher, 5000, { token: "gho_test", userAgent: "percent-blood", requirePublic: true }),
      404,
      "not found",
    );
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer gho_test");
    expect((calls[0].init.headers as Record<string, string>)["User-Agent"]).toBe("percent-blood");

    const user = await fetchAuthenticatedUser("gho_test", makeFetcher(() => json({ login: "acme" })));
    expect(user).toEqual({ login: "acme" });

    const repos = await listUserPublicRepos(
      "gho_test",
      makeFetcher((url) => {
        if (url.startsWith("https://api.github.com/user/repos?")) {
          return json([
            { owner: { login: "acme" }, name: "pub", private: false, language: "Blood", pushed_at: "2027-01-01T00:00:00Z", fork: false },
            { owner: { login: "acme" }, name: "priv", private: true, language: "Blood", pushed_at: "2027-01-01T00:00:00Z", fork: false },
          ]);
        }
        if (url.startsWith("https://api.github.com/user/orgs?")) {
          return json([{ login: "designxdevelop" }]);
        }
        if (url.startsWith("https://api.github.com/orgs/designxdevelop/repos?")) {
          return json([
            { owner: { login: "designxdevelop" }, name: "dxd-percent-blood", private: false, language: "Blood", pushed_at: "2027-01-02T00:00:00Z", fork: false },
            { owner: { login: "designxdevelop" }, name: "internal", private: true, language: "TypeScript", pushed_at: "2027-01-03T00:00:00Z", fork: false },
          ]);
        }
        throw new Error(`unexpected url ${url}`);
      }),
    );
    expect(repos).toEqual([
      { fullName: "designxdevelop/dxd-percent-blood", owner: "designxdevelop", name: "dxd-percent-blood", language: "Blood", pushedAt: "2027-01-02T00:00:00Z", fork: false },
      { fullName: "acme/pub", owner: "acme", name: "pub", language: "Blood", pushedAt: "2027-01-01T00:00:00Z", fork: false },
    ]);
  });
});
