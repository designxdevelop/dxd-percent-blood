import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "dxd-percent-blood",
    compatibilityDate: "2026-12-27",
    entrypoint: "./worker.ts",
    domains: ["blood.designxdevelop.com"],
    workersDev: false,
    assets: {
      runWorkerFirst: ["/auth/*", "/api/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      GITHUB_CLIENT_ID: bindings.secret(),
      GITHUB_CLIENT_SECRET: bindings.secret(),
    },
    observability: {
      enabled: true, headSamplingRate: 0.1, redactQueryString: true,
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
  },
});
