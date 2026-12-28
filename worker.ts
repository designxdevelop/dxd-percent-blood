import { analyze, RepoError } from "./github";

export default {
  async fetch(req: Request): Promise<Response> {
    const { pathname, origin } = new URL(req.url);
    if (pathname !== "/analyze" || req.method !== "POST")
      return new Response("Not found", { status: 404 });
    if (req.headers.has("origin") && req.headers.get("origin") !== origin)
      return new Response("Cross-origin request refused.", { status: 403 });

    try {
      const reader = req.body?.getReader();
      const decoder = new TextDecoder();
      let input = "", size = 0;
      while (reader) {
        const {value, done} = await reader.read();
        if (done) break;
        size += value.length;
        if (size > 2048) {
          await reader.cancel();
          return new Response("Repository URL too long.", { status: 413 });
        }
        input += decoder.decode(value, { stream: true });
      }
      const r = await analyze(input + decoder.decode());
      // Git refs and slugs cannot contain newlines. See app/analysis.blood.
      return new Response([r.bloodBytes, r.totalBytes, r.bloodFiles, r.totalFiles, r.repo, r.branch].join("\n"));
    } catch (error) {
      if (error instanceof RepoError) return new Response(error.message, { status: error.status });
      return new Response("Sample lost. Please try again.", { status: 500 });
    }
  },
};
