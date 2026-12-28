import { cachedAnalyzer, RepoError } from "./github";

const analyze = cachedAnalyzer();

// One blood-web hook per pending sample. GitHub applies the visitor's IP quota.
export default {
  async mounted(el: HTMLElement, ctx: { push(event: string, data: string): void }) {
    let data: string;
    try {
      const r = await analyze(el.dataset.repo ?? "");
      data = [200, r.bloodBytes, r.totalBytes, r.bloodFiles, r.totalFiles, r.repo, r.branch].join("\n");
    } catch (e) {
      data = e instanceof RepoError ? `${e.status}\n${e.message}` : "500\nSample lost. Try again.";
    }
    if (el.isConnected) ctx.push("sample", data);
  },
};
