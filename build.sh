#!/bin/sh
set -eu
rev=49f7dca595840836a4edbdd2894113de9f5e3cd0
if [ ! -d .blood-web ]; then
  git clone --revision="$rev" https://github.com/anomalyco/blood-web .blood-web
fi
test "$(git -C .blood-web rev-parse HEAD)" = "$rev" || { echo "Expected blood-web at $rev"; exit 1; }
cp .blood-web/js/blood-dom.min.js public/blood-dom.js
cp .blood-web/js/blood-gpu.min.js public/blood-gpu.js
bun build analyze.ts --target browser --outfile public/analyze.js
bun -e 'const token = process.env.PUBLIC_POSTHOG_TOKEN ?? ""; const region = process.env.PUBLIC_POSTHOG_REGION ?? "us"; if (token && (!/^phc_[a-zA-Z0-9_-]+$/.test(token) || !["us","eu"].includes(region))) throw Error("Expected public PostHog project token and region"); const output = await Bun.build({entrypoints:["analytics.ts"],outdir:"public",target:"browser",define:{"process.env.PUBLIC_POSTHOG_TOKEN":JSON.stringify(token),"process.env.PUBLIC_POSTHOG_REGION":JSON.stringify(region)}}); if (!output.success) throw new AggregateError(output.logs)'
if [ -x target/wasm-ld ]; then export BLOOD_WASM_LD="${BLOOD_WASM_LD:-$PWD/target/wasm-ld}"; fi
# Embed the fragment program in the island, with no extra browser request.
bun -e 'const glsl = await Bun.file("liquid.frag").text(); await Bun.write("app/shader.blood", `namespace percent\npriv fn shader() -> str { ${JSON.stringify(glsl)} }\n`)'
blood build percent.root -o public/app.wasm --emit cdylib --target wasm32-unknown-unknown --opt z
