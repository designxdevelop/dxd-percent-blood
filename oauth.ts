import { analyze, fetchAuthenticatedUser, listUserPublicRepos, RepoError } from "./github";

export interface AuthEnv {
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
  APP_ORIGIN?: string;
}

type Fetcher = typeof fetch;

const AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const TOKEN_URL = "https://github.com/login/oauth/access_token";
const OAUTH_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 15_000;

const enc = new TextEncoder();
const dec = new TextDecoder();

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function randomToken(bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toBase64Url(buf);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest("SHA-256", enc.encode(`percent-blood-cookie-v1:${secret}`));
  return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

async function seal(payload: unknown, secret: string, aad: string): Promise<string> {
  const key = await deriveKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const plaintext = enc.encode(JSON.stringify(payload));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, key, plaintext),
  );
  return `${toBase64Url(iv)}.${toBase64Url(ciphertext)}`;
}

async function unseal<T>(token: string, secret: string, aad: string): Promise<T | null> {
  const dot = token.indexOf(".");
  if (dot <= 0 || dot !== token.lastIndexOf(".")) return null;
  const iv = fromBase64Url(token.slice(0, dot));
  const ciphertext = fromBase64Url(token.slice(dot + 1));
  if (!iv || iv.length !== 12 || !ciphertext || ciphertext.length < 16) return null;
  try {
    const key = await deriveKey(secret);
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(aad) },
      key,
      ciphertext as BufferSource,
    );
    return JSON.parse(dec.decode(plain)) as T;
  } catch {
    return null;
  }
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
  return toBase64Url(new Uint8Array(digest));
}

function cookieNames(secure: boolean): { session: string; oauth: string } {
  return secure
    ? { session: "__Host-pb_session", oauth: "__Host-pb_oauth" }
    : { session: "pb_session", oauth: "pb_oauth" };
}

function parseCookies(req: Request): Map<string, string> {
  const map = new Map<string, string>();
  const raw = req.headers.get("cookie");
  if (!raw) return map;
  for (const part of raw.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name && !map.has(name)) map.set(name, val);
  }
  return map;
}

function serializeCookie(name: string, value: string, opts: { maxAge: number; secure: boolean }): string {
  const parts = [
    `${name}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`,
  ];
  if (opts.secure) parts.push("Secure");
  return parts.join("; ");
}

function jsonResponse(body: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  for (const [k, v] of new Headers(extraHeaders)) headers.append(k, v);
  return new Response(JSON.stringify(body), { status, headers });
}

function redirectResponse(location: string, cookies: string[] = []): Response {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set("Location", location);
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}

function cookieSecret(env: AuthEnv): string {
  return env.SESSION_SECRET?.trim() || env.GITHUB_CLIENT_SECRET?.trim() || "";
}

function isConfigured(env: AuthEnv): boolean {
  return Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim());
}

function resolveOrigin(req: Request, env: AuthEnv): string {
  const configured = env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin;
    } catch {
      // Fall back to request URL origin.
    }
  }
  return new URL(req.url).origin;
}

function isSameOriginPost(req: Request, reqOrigin: string): boolean {
  const origin = req.headers.get("origin");
  if (origin) return origin === reqOrigin;
  const fetchSite = req.headers.get("sec-fetch-site");
  return fetchSite === "same-origin";
}

type SessionData = { token: string; login: string; exp: number };
type OAuthStateData = { state: string; verifier: string; exp: number };

async function readSession(
  req: Request,
  env: AuthEnv,
  secure: boolean,
  now: () => number,
): Promise<{ session: SessionData | null; hadCookie: boolean }> {
  const secret = cookieSecret(env);
  const { session: cookieName } = cookieNames(secure);
  const raw = parseCookies(req).get(cookieName);
  if (!raw) return { session: null, hadCookie: false };
  if (!secret) return { session: null, hadCookie: true };
  const data = await unseal<SessionData>(raw, secret, "session-v2");
  if (
    !data ||
    typeof data.token !== "string" ||
    !data.token ||
    typeof data.login !== "string" ||
    !data.login ||
    typeof data.exp !== "number" ||
    data.exp <= now()
  ) {
    return { session: null, hadCookie: true };
  }
  return { session: data, hadCookie: true };
}

async function exchangeCode(
  code: string,
  verifier: string,
  redirectUri: string,
  env: AuthEnv,
  fetcher: Fetcher,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
  try {
    const res = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "percent-blood",
      },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID!.trim(),
        client_secret: env.GITHUB_CLIENT_SECRET!.trim(),
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
      redirect: "manual",
      signal: controller.signal,
    });
    if (res.type === "opaqueredirect" || res.redirected || (res.status >= 300 && res.status < 400)) {
      throw new Error("unexpected redirect");
    }
    if (!res.ok) throw new Error(`token exchange failed (${res.status})`);
    const body = (await res.json()) as Record<string, unknown>;
    const token = typeof body?.access_token === "string" ? body.access_token : "";
    if (!token || token.length > 512 || /[\u0000-\u001f\u007f]/.test(token)) {
      throw new Error("missing access token");
    }
    return token;
  } finally {
    clearTimeout(timer);
  }
}

export async function handleApiRequest(
  req: Request,
  env: AuthEnv,
  fetcher: Fetcher = fetch,
  now: () => number = Date.now,
): Promise<Response | null> {
  const url = new URL(req.url);
  const { pathname } = url;

  if (
    pathname !== "/auth/github" &&
    pathname !== "/auth/github/callback" &&
    pathname !== "/auth/logout" &&
    pathname !== "/api/session" &&
    pathname !== "/api/repos" &&
    pathname !== "/api/analyze"
  ) {
    return null;
  }

  const origin = resolveOrigin(req, env);
  const secure = new URL(origin).protocol === "https:";
  const names = cookieNames(secure);

  if (pathname === "/auth/github") {
    if (req.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405);
    if (!isConfigured(env)) {
      return redirectResponse(`${origin}/?checkin=unconfigured`);
    }
    const state = randomToken(32);
    const verifier = randomToken(32);
    const challenge = await pkceChallenge(verifier);
    const secret = cookieSecret(env);
    const oauthCookieVal = await seal(
      { state, verifier, exp: now() + OAUTH_TTL_MS } satisfies OAuthStateData,
      secret,
      "oauth",
    );
    const callbackUrl = `${origin}/auth/github/callback`;
    const authUrl = new URL(AUTHORIZE_URL);
    authUrl.searchParams.set("client_id", env.GITHUB_CLIENT_ID!.trim());
    authUrl.searchParams.set("redirect_uri", callbackUrl);
    authUrl.searchParams.set("scope", "read:org");
    authUrl.searchParams.set("state", state);
    authUrl.searchParams.set("code_challenge", challenge);
    authUrl.searchParams.set("code_challenge_method", "S256");

    return redirectResponse(authUrl.toString(), [
      serializeCookie(names.oauth, oauthCookieVal, { maxAge: OAUTH_TTL_MS / 1000, secure }),
    ]);
  }

  if (pathname === "/auth/github/callback") {
    if (req.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405);
    const clearOauth = serializeCookie(names.oauth, "", { maxAge: 0, secure });
    if (!isConfigured(env)) {
      return redirectResponse(`${origin}/?checkin=unconfigured`, [clearOauth]);
    }
    const oauthErr = url.searchParams.get("error");
    if (oauthErr) {
      const code = oauthErr === "access_denied" ? "cancelled" : "error";
      return redirectResponse(`${origin}/?checkin=${code}`, [clearOauth]);
    }
    const code = url.searchParams.get("code") ?? "";
    const state = url.searchParams.get("state") ?? "";
    const rawOauth = parseCookies(req).get(names.oauth);
    const secret = cookieSecret(env);
    const saved = rawOauth ? await unseal<OAuthStateData>(rawOauth, secret, "oauth") : null;
    if (
      !code ||
      !state ||
      !saved ||
      typeof saved.state !== "string" ||
      typeof saved.verifier !== "string" ||
      typeof saved.exp !== "number" ||
      saved.exp <= now() ||
      !timingSafeEqual(state, saved.state)
    ) {
      return redirectResponse(`${origin}/?checkin=error`, [clearOauth]);
    }
    try {
      const callbackUrl = `${origin}/auth/github/callback`;
      const accessToken = await exchangeCode(code, saved.verifier, callbackUrl, env, fetcher);
      const user = await fetchAuthenticatedUser(accessToken, fetcher);
      const sessionVal = await seal(
        { token: accessToken, login: user.login, exp: now() + SESSION_TTL_MS } satisfies SessionData,
        secret,
        "session-v2",
      );
      return redirectResponse(`${origin}/?checkin=ok`, [
        clearOauth,
        serializeCookie(names.session, sessionVal, { maxAge: SESSION_TTL_MS / 1000, secure }),
      ]);
    } catch {
      return redirectResponse(`${origin}/?checkin=error`, [clearOauth]);
    }
  }

  if (pathname === "/auth/logout") {
    if (req.method !== "POST") return jsonResponse({ error: "Method not allowed." }, 405);
    if (!isSameOriginPost(req, new URL(req.url).origin)) {
      return jsonResponse({ error: "Cross-site logout refused." }, 403);
    }
    return jsonResponse(
      { ok: true },
      200,
      { "Set-Cookie": serializeCookie(names.session, "", { maxAge: 0, secure }) },
    );
  }

  if (pathname === "/api/session") {
    if (req.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405);
    const { session, hadCookie } = await readSession(req, env, secure, now);
    const headers: HeadersInit = !session && hadCookie
      ? { "Set-Cookie": serializeCookie(names.session, "", { maxAge: 0, secure }) }
      : {};
    return jsonResponse(
      {
        configured: isConfigured(env),
        user: session ? { login: session.login } : null,
      },
      200,
      headers,
    );
  }

  if (pathname === "/api/repos") {
    if (req.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405);
    const { session, hadCookie } = await readSession(req, env, secure, now);
    if (!session) {
      const headers: HeadersInit = hadCookie
        ? { "Set-Cookie": serializeCookie(names.session, "", { maxAge: 0, secure }) }
        : {};
      return jsonResponse({ error: "Check in with GitHub first." }, 401, headers);
    }
    try {
      const repos = await listUserPublicRepos(session.token, fetcher);
      return jsonResponse({ repos }, 200);
    } catch (err) {
      if (err instanceof RepoError) {
        const headers: HeadersInit = err.status === 401
          ? { "Set-Cookie": serializeCookie(names.session, "", { maxAge: 0, secure }) }
          : {};
        return jsonResponse({ error: err.message }, err.status, headers);
      }
      return jsonResponse({ error: "Could not load your GitHub repositories." }, 502);
    }
  }

  if (pathname === "/api/analyze") {
    if (req.method !== "GET") return jsonResponse({ error: "Method not allowed." }, 405);
    const { session, hadCookie } = await readSession(req, env, secure, now);
    if (!session) {
      const headers: HeadersInit = hadCookie
        ? { "Set-Cookie": serializeCookie(names.session, "", { maxAge: 0, secure }) }
        : {};
      return jsonResponse({ error: "Check in with GitHub first." }, 401, headers);
    }
    const repo = url.searchParams.get("repo") ?? "";
    try {
      const result = await analyze(repo, fetcher, 15_000, {
        token: session.token,
        userAgent: "percent-blood",
        requirePublic: true,
      });
      return jsonResponse(result, 200);
    } catch (err) {
      if (err instanceof RepoError) {
        const headers: HeadersInit = err.status === 401
          ? { "Set-Cookie": serializeCookie(names.session, "", { maxAge: 0, secure }) }
          : {};
        return jsonResponse({ error: err.message }, err.status, headers);
      }
      return jsonResponse({ error: "Sample lost. Try again." }, 500);
    }
  }

  return null;
}
