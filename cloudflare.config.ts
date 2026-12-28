import { defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "dxd-percent-blood",
    compatibilityDate: "2026-12-27",
    domains: ["blood.designxdevelop.com"],
    workersDev: false,
    observability: {
      enabled: true, headSamplingRate: 0.1, redactQueryString: true,
      traces: { enabled: true, headSamplingRate: 0.01 },
    },
  },
});
