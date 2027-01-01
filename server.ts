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

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 4367,
  idleTimeout: 40,
  maxRequestBodySize: 2048,
  async fetch(req) {
    const api = await handleApiRequest(req, env);
    if (api) return api;
    const { pathname } = new URL(req.url);
    const asset = assets.get(pathname);
    if (asset && req.method === "GET") return new Response(Bun.file(asset), {
      headers: { "Cache-Control": "no-cache", "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://api.github.com; base-uri 'none'" },
    });
    return new Response("Not found", { status: 404 });
  },
});
console.log(server.url.href);
