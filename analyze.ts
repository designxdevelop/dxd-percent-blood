import { cachedAnalyzer, RepoError } from "./github";
import type {} from "./analytics";

const analyze = cachedAnalyzer();

// One blood-web hook per pending sample. GitHub applies the visitor's IP quota.
export default {
  async mounted(el: HTMLElement, ctx: { push(event: string, data: string): void }) {
    let data: string;
    const source = el.dataset.example === "yes" ? "example" : "manual";
    const start = performance.now();
    window.captureBlood?.({name: "blood_test_started", source});
    try {
      const r = await analyze(el.dataset.repo ?? "");
      const fields = [200, r.bloodBytes, r.totalBytes, r.bloodFiles, r.totalFiles, r.repo, r.branch];
      if (r.verdict || r.artwork) fields.push(r.verdict ?? "");
      if (r.artwork) fields.push(r.artwork);
      data = fields.join("\n");
      const ms = performance.now() - start;
      if (r.totalBytes === 0) {
        window.captureBlood?.({name: "blood_test_failed", source, status: 204, ms});
      } else {
        const result = r.bloodBytes === 0 ? "zero" : r.bloodBytes === r.totalBytes ? "pure" : "mixed";
        window.captureBlood?.({name: "blood_test_completed", source, result, ms});
      }
    } catch (e) {
      data = e instanceof RepoError ? `${e.status}\n${e.message}` : "500\nSample lost. Try again.";
      window.captureBlood?.({name: "blood_test_failed", source, status: e instanceof RepoError ? e.status : 500, ms: performance.now() - start});
    }
    if (el.isConnected) ctx.push("sample", data);
  },
};
