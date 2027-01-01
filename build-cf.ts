import { resolve } from "node:path";
import { mkdir } from "node:fs/promises";
import { resolveAndParseConfig } from "@cloudflare/config";
import {
  cleanBuildOutputDir,
  getWorkerBundleDir,
  writeAssets,
  writeRootConfig,
  writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import rawConfig from "./cloudflare.config";

const root = process.cwd();
const parsed = await resolveAndParseConfig(rawConfig, { isPreview: false });
if (!parsed.success) {
  throw new Error(`Invalid cloudflare.config.ts: ${JSON.stringify(parsed.error.issues)}`);
}

if (!parsed.data.worker) {
  throw new Error("Expected worker configuration in cloudflare.config.ts");
}

const { worker, ...settings } = parsed.data;

await cleanBuildOutputDir(root);
await writeRootConfig({
  root,
  settings,
  buildContext: { isPreview: false },
  producer: { name: "percent-blood", version: "1.0.0" },
});

const bundleDir = getWorkerBundleDir(root);
await mkdir(bundleDir, { recursive: true });

const built = await Bun.build({
  entrypoints: [resolve(root, "worker.ts")],
  outdir: bundleDir,
  target: "browser",
  format: "esm",
  minify: true,
});
if (!built.success) {
  throw new AggregateError(built.logs, "Failed to bundle worker.ts");
}

await writeWorkerConfig({
  root,
  config: worker,
  manifest: {
    type: "complete",
    mainModule: "worker.js",
    modules: {
      "worker.js": { type: "esm" },
    },
  },
});

await writeAssets({
  root,
  sourceDirectory: resolve(root, "public"),
});

console.log("Built Cloudflare output in .cloudflare/output/v1/");
