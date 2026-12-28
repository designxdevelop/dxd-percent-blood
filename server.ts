import worker from "./worker";

const assets = new Map(Array.from(new Bun.Glob("*").scanSync("public"), name => [
  "/" + name, "public/" + name,
] as const));
assets.set("/", "public/index.html");

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 4367,
  idleTimeout: 40,
  maxRequestBodySize: 2048,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === "/analyze") return worker.fetch(req);
    const asset = assets.get(pathname);
    if (asset && req.method === "GET") return new Response(Bun.file(asset), {
      headers: { "Cache-Control": "no-cache", "Content-Security-Policy": "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; base-uri 'none'" },
    });
    return new Response("Not found", { status: 404 });
  },
});
console.log(server.url.href);
