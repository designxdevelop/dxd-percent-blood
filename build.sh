#!/bin/sh
set -eu
rev=c5a040364734a80a847bca44cd63f6c66fcfdd15
if [ ! -d .blood-web ]; then
  git clone --revision="$rev" https://github.com/anomalyco/blood-web .blood-web
fi
test "$(git -C .blood-web rev-parse HEAD)" = "$rev" || { echo "Expected blood-web at $rev"; exit 1; }
cp .blood-web/js/blood-dom.min.js public/blood-dom.js
cp .blood-web/js/blood-gpu.min.js public/blood-gpu.js
bun build analyze.ts --target browser --outfile public/analyze.js
if [ -x target/wasm-ld ]; then export BLOOD_WASM_LD="${BLOOD_WASM_LD:-$PWD/target/wasm-ld}"; fi
# Embed the fragment program in the island, with no extra browser request.
bun -e 'const glsl = await Bun.file("liquid.frag").text(); await Bun.write("app/shader.blood", `namespace percent\npriv fn shader() -> str { ${JSON.stringify(glsl)} }\n`)'
blood build percent.root -o public/app.wasm --emit cdylib --target wasm32-unknown-unknown --opt z
