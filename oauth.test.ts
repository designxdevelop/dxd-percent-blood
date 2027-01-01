import { describe, expect, test } from "bun:test";
import { handleApiRequest, type AuthEnv } from "./oauth";

const env: AuthEnv = {
  GITHUB_CLIENT_ID: "cid_test_123",
  GITHUB_CLIENT_SECRET: "csec_test_456",
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function cookiePair(setCookies: string[], name: string): string {
  const match = setCookies.find((c) => c.startsWith(`${name}=`));
  if (!match) throw new Error(`Missing Set-Cookie for ${name}`);
  return match.split(";")[0];
}

function getSetCookies(res: Response): string[] {
  return res.headers.getSetCookie();
}

describe("OAuth lab check-in", () => {
  test("passes non-API paths through as null", async () => {
    const res = await handleApiRequest(new Request("https://blood.designxdevelop.com/"), env);
    expect(res).toBeNull();
    const asset = await handleApiRequest(new Request("https://blood.designxdevelop.com/style.css"), env);
    expect(asset).toBeNull();
  });

  test("reports unconfigured session cleanly when secrets are absent", async () => {
    const res = await handleApiRequest(new Request("http://127.0.0.1:4367/api/session"), {});
    expect(res?.status).toBe(200);
    expect(await res?.json()).toEqual({ configured: false, user: null });

    const start = await handleApiRequest(new Request("http://127.0.0.1:4367/auth/github"), {});
    expect(start?.status).toBe(302);
    expect(start?.headers.get("location")).toBe("http://127.0.0.1:4367/?checkin=unconfigured");
  });

  test("completes full PKCE OAuth check-in, lists public repos, analyzes with token, and checks out", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (input: unknown, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "https://github.com/login/oauth/access_token") {
        const body = JSON.parse(String(init.body));
        expect(body.client_id).toBe("cid_test_123");
        expect(body.client_secret).toBe("csec_test_456");
        expect(body.code).toBe("gh_code_abc");
        expect(body.redirect_uri).toBe("https://blood.designxdevelop.com/auth/github/callback");
        expect(typeof body.code_verifier).toBe("string");
        expect(body.code_verifier.length).toBeGreaterThan(20);
        return json({ access_token: "gho_secret_token", token_type: "bearer", scope: "" });
      }
      if (url === "https://api.github.com/user") {
        expect((init.headers as Record<string, string>).Authorization).toBe("Bearer gho_secret_token");
        return json({ login: "octocat" });
      }
      if (url.startsWith("https://api.github.com/user/repos?")) {
        return json([
          { name: "blood-app", owner: { login: "octocat" }, private: false, language: "Blood", pushed_at: "2027-01-01T00:00:00Z", fork: false },
          { name: "secret-repo", owner: { login: "octocat" }, private: true, language: "TypeScript", pushed_at: "2027-01-01T00:00:00Z", fork: false },
          { name: "forked-lib", owner: { login: "octocat" }, private: false, language: "Rust", pushed_at: "2026-12-01T00:00:00Z", fork: true },
        ]);
      }
      if (url.startsWith("https://api.github.com/user/orgs?")) {
        return json([{ login: "designxdevelop" }]);
      }
      if (url.startsWith("https://api.github.com/orgs/designxdevelop/repos?")) {
        return json([
          { name: "dxd-percent-blood", owner: { login: "designxdevelop" }, private: false, language: "Blood", pushed_at: "2027-01-02T00:00:00Z", fork: false },
          { name: "private-org-repo", owner: { login: "designxdevelop" }, private: true, language: "TypeScript", pushed_at: "2027-01-03T00:00:00Z", fork: false },
        ]);
      }
      if (url === "https://api.github.com/repos/octocat/blood-app") {
        expect((init.headers as Record<string, string>).Authorization).toBe("Bearer gho_secret_token");
        return json({ default_branch: "main", private: false });
      }
      if (url === "https://api.github.com/repos/octocat/blood-app/git/trees/main?recursive=1") {
        return json({
          truncated: false,
          tree: [
            { path: "main.blood", type: "blob", mode: "100644", size: 300 },
            { path: "app.ts", type: "blob", mode: "100644", size: 100 },
          ],
        });
      }
      if (url === "https://api.github.com/repos/octocat/secret-repo") {
        return json({ default_branch: "main", private: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as unknown as typeof fetch;

    // 1. Start OAuth flow
    const startRes = await handleApiRequest(
      new Request("https://blood.designxdevelop.com/auth/github"),
      env,
      fetcher,
    );
    expect(startRes?.status).toBe(302);
    const authorizeUrl = new URL(startRes!.headers.get("location")!);
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(authorizeUrl.searchParams.get("client_id")).toBe("cid_test_123");
    expect(authorizeUrl.searchParams.get("scope")).toBe("read:org"); // Read-only org membership + public repos
    expect(authorizeUrl.searchParams.get("code_challenge_method")).toBe("S256");
    const state = authorizeUrl.searchParams.get("state")!;
    const oauthSetCookies = getSetCookies(startRes!);
    expect(oauthSetCookies[0]).toContain("__Host-pb_oauth=");
    expect(oauthSetCookies[0]).toContain("HttpOnly");
    expect(oauthSetCookies[0]).toContain("Secure");
    const oauthCookie = cookiePair(oauthSetCookies, "__Host-pb_oauth");

    // 2. Callback with matching state
    const cbRes = await handleApiRequest(
      new Request(`https://blood.designxdevelop.com/auth/github/callback?code=gh_code_abc&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: oauthCookie },
      }),
      env,
      fetcher,
    );
    expect(cbRes?.status).toBe(302);
    expect(cbRes?.headers.get("location")).toBe("https://blood.designxdevelop.com/?checkin=ok");
    const cbCookies = getSetCookies(cbRes!);
    const sessionCookie = cookiePair(cbCookies, "__Host-pb_session");
    expect(sessionCookie).not.toContain("gho_secret_token");

    // 3. Session endpoint exposes login only, never token
    const sessionRes = await handleApiRequest(
      new Request("https://blood.designxdevelop.com/api/session", {
        headers: { Cookie: sessionCookie },
      }),
      env,
      fetcher,
    );
    expect(sessionRes?.status).toBe(200);
    const sessionBody = await sessionRes!.json();
    expect(sessionBody).toEqual({ configured: true, user: { login: "octocat" } });
    expect(JSON.stringify(sessionBody)).not.toContain("gho_secret_token");

    // 4. Repos endpoint returns only public user and org repos, sorted by most recent push
    const reposRes = await handleApiRequest(
      new Request("https://blood.designxdevelop.com/api/repos", {
        headers: { Cookie: sessionCookie },
      }),
      env,
      fetcher,
    );
    expect(reposRes?.status).toBe(200);
    expect(await reposRes!.json()).toEqual({
      repos: [
        { fullName: "designxdevelop/dxd-percent-blood", owner: "designxdevelop", name: "dxd-percent-blood", language: "Blood", pushedAt: "2027-01-02T00:00:00Z", fork: false },
        { fullName: "octocat/blood-app", owner: "octocat", name: "blood-app", language: "Blood", pushedAt: "2027-01-01T00:00:00Z", fork: false },
        { fullName: "octocat/forked-lib", owner: "octocat", name: "forked-lib", language: "Rust", pushedAt: "2026-12-01T00:00:00Z", fork: true },
      ],
    });

    // 5. Authenticated analyze works for public repos and refuses private repos
    const analyzeRes = await handleApiRequest(
      new Request("https://blood.designxdevelop.com/api/analyze?repo=octocat/blood-app", {
        headers: { Cookie: sessionCookie },
      }),
      env,
      fetcher,
    );
    expect(analyzeRes?.status).toBe(200);
    expect(await analyzeRes!.json()).toEqual({
      repo: "octocat/blood-app",
      branch: "main",
      bloodBytes: 300,
      totalBytes: 400,
      bloodFiles: 1,
      totalFiles: 2,
    });

    const privateRes = await handleApiRequest(
      new Request("https://blood.designxdevelop.com/api/analyze?repo=octocat/secret-repo", {
        headers: { Cookie: sessionCookie },
      }),
      env,
      fetcher,
    );
    expect(privateRes?.status).toBe(404);

    // 6. Logout blocks cross-site POST and clears cookie on same-origin POST
    const crossSiteLogout = await handleApiRequest(
      new Request("https://blood.designxdevelop.com/auth/logout", {
        method: "POST",
        headers: { Origin: "https://evil.example", Cookie: sessionCookie },
      }),
      env,
      fetcher,
    );
    expect(crossSiteLogout?.status).toBe(403);

    const logoutRes = await handleApiRequest(
      new Request("https://blood.designxdevelop.com/auth/logout", {
        method: "POST",
        headers: { Origin: "https://blood.designxdevelop.com", Cookie: sessionCookie },
      }),
      env,
      fetcher,
    );
    expect(logoutRes?.status).toBe(200);
    expect(getSetCookies(logoutRes!)[0]).toContain("__Host-pb_session=;");
    expect(getSetCookies(logoutRes!)[0]).toContain("Max-Age=0");
  });

  test("rejects OAuth callback with mismatched state or missing cookie", async () => {
    const startRes = await handleApiRequest(new Request("http://127.0.0.1:4367/auth/github"), env);
    const oauthCookie = cookiePair(getSetCookies(startRes!), "pb_oauth");

    const badState = await handleApiRequest(
      new Request("http://127.0.0.1:4367/auth/github/callback?code=abc&state=wrong", {
        headers: { Cookie: oauthCookie },
      }),
      env,
    );
    expect(badState?.status).toBe(302);
    expect(badState?.headers.get("location")).toBe("http://127.0.0.1:4367/?checkin=error");

    const cancelled = await handleApiRequest(
      new Request("http://127.0.0.1:4367/auth/github/callback?error=access_denied"),
      env,
    );
    expect(cancelled?.status).toBe(302);
    expect(cancelled?.headers.get("location")).toBe("http://127.0.0.1:4367/?checkin=cancelled");
  });

  test("rejects swapped OAuth state cookie as a session cookie", async () => {
    const startRes = await handleApiRequest(new Request("http://127.0.0.1:4367/auth/github"), env);
    const oauthCookie = cookiePair(getSetCookies(startRes!), "pb_oauth");
    const forgedSession = oauthCookie.replace("pb_oauth=", "pb_session=");

    const res = await handleApiRequest(
      new Request("http://127.0.0.1:4367/api/session", {
        headers: { Cookie: forgedSession },
      }),
      env,
    );
    expect(res?.status).toBe(200);
    expect(await res!.json()).toEqual({ configured: true, user: null });
    expect(getSetCookies(res!)[0]).toContain("pb_session=;");
  });

  test("clears session when GitHub revokes token (401)", async () => {
    const now = () => 1_700_000_000_000;
    let step = "login";
    const fetcher = (async (input: unknown) => {
      const url = String(input);
      if (url === "https://github.com/login/oauth/access_token") {
        return json({ access_token: "gho_revoked" });
      }
      if (url === "https://api.github.com/user") {
        return json({ login: "octocat" });
      }
      if (step === "revoked") {
        return json({ message: "Bad credentials" }, 401);
      }
      throw new Error(`Unexpected: ${url}`);
    }) as unknown as typeof fetch;

    const startRes = await handleApiRequest(new Request("http://127.0.0.1:4367/auth/github"), env, fetcher, now);
    const state = new URL(startRes!.headers.get("location")!).searchParams.get("state")!;
    const oauthCookie = cookiePair(getSetCookies(startRes!), "pb_oauth");
    const cbRes = await handleApiRequest(
      new Request(`http://127.0.0.1:4367/auth/github/callback?code=c&state=${encodeURIComponent(state)}`, {
        headers: { Cookie: oauthCookie },
      }),
      env,
      fetcher,
      now,
    );
    const sessionCookie = cookiePair(getSetCookies(cbRes!), "pb_session");

    step = "revoked";
    const reposRes = await handleApiRequest(
      new Request("http://127.0.0.1:4367/api/repos", {
        headers: { Cookie: sessionCookie },
      }),
      env,
      fetcher,
      now,
    );
    expect(reposRes?.status).toBe(401);
    expect(getSetCookies(reposRes!)[0]).toContain("pb_session=;");
    expect(getSetCookies(reposRes!)[0]).toContain("Max-Age=0");
  });
});
