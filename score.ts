export interface TreeEntry {
  path: string;
  type: string;
  mode: string;
  size?: number;
}

export interface Score {
  bloodBytes: number;
  totalBytes: number;
  bloodFiles: number;
  totalFiles: number;
  verdict?: string;
  artwork?: "anemia" | "vampire" | "archive" | "origin";
}

/** Extensions treated as source code, excluding Blood (handled separately). */
const SOURCE_EXTENSIONS = new Set([
  // Web
  "js", "jsx", "mjs", "cjs", "ts", "tsx", "mts", "cts",
  "html", "htm", "xhtml", "css", "scss", "sass", "less", "styl",
  "vue", "svelte", "astro",
  // General-purpose and JVM
  "py", "pyw", "pyi", "rb", "rake", "go", "rs", "java",
  "kt", "kts", "scala", "sc", "groovy", "swift", "m", "mm",
  "c", "h", "cc", "cp", "cpp", "cxx", "hh", "hpp", "hxx", "ipp", "tpp",
  "cs", "csx", "fs", "fsi", "fsx", "vb", "php", "phtml", "lua",
  "r", "dart", "ex", "exs", "erl", "hrl", "hs", "lhs",
  "clj", "cljs", "cljc", "ml", "mli", "nim", "zig", "v", "jl",
  "cr", "elm", "purs", "hx", "coffee", "d",
  // Scripts, shells and query/markup languages
  "pl", "pm", "sh", "bash", "zsh", "fish", "ksh", "ps1", "psm1", "psd1",
  "bat", "cmd", "sql", "graphql", "gql", "proto", "thrift",
  "asm", "s", "sol", "tf", "tfvars", "hcl", "nix",
  "scm", "ss", "rkt", "lisp", "lsp", "el", "adb", "ads",
  "pas", "f", "f90", "f95", "f03", "cob", "cbl", "pro", "tcl", "awk",
  "sv", "svh", "vh", "ino",
]);

/** Directory names that hold dependencies or build output. */
const EXCLUDED_DIRS = new Set([
  // Dependencies / vendored code
  "node_modules", "bower_components", "jspm_packages", "vendor",
  "third_party", "third-party", "3rdparty", "deps", "pods", "carthage",
  "site-packages", "venv", ".venv", "virtualenv", "__pypackages__",
  ".yarn", ".pnpm-store",
  // Build, cache and generated output
  "dist", "build", "out", "target", "obj", "coverage",
  ".next", ".nuxt", ".output", ".svelte-kit", ".vercel", ".netlify",
  ".cache", ".parcel-cache", ".turbo", ".vite", ".angular",
  "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache",
  ".tox", ".nox", ".gradle", ".dart_tool", ".pub-cache",
  "elm-stuff", ".stack-work", "deriveddata", "generated", "__generated__",
  // VCS metadata
  ".git", ".hg", ".svn",
]);

/** Filename patterns for minified or obviously generated code. */
function isGeneratedFile(name: string): boolean {
  return (
    /(?:^|[._-])min(?:[._-]|$)/.test(name) ||
    /(?:^|[._-])(?:bundle|chunk)(?:[._-]|$)/.test(name) ||
    /(?:^|[._-])generated(?:[._-]|$)/.test(name) ||
    /[._-]gen[._-]/.test(name) ||
    /[._-]g\.dart$/.test(name) ||
    /[._-]freezed\.dart$/.test(name) ||
    /[._-]pb2(?:_grpc)?\.py$/.test(name) ||
    /\.pb\.[^.]+$/.test(name) ||
    /\.designer\.cs$/.test(name)
  );
}

function isExcludedPath(path: string): boolean {
  const segments = path.split("/").filter((part) => part !== "" && part !== ".");
  const base = segments.pop();
  if (!base) return true;

  for (const segment of segments) {
    const dir = segment.toLowerCase();
    if (EXCLUDED_DIRS.has(dir) || dir.endsWith(".egg-info")) return true;
  }

  return isGeneratedFile(base.toLowerCase());
}

function extensionOf(base: string): string {
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function isRegularFile(entry: TreeEntry): boolean {
  return (
    entry.type === "blob" &&
    (entry.mode === "100644" || entry.mode === "100755")
  );
}

// Configuration affects the joke only. Never add its bytes to the source total.
const CONFIG = new Set(["yaml", "yml", "toml", "ini", "cfg", "conf", "properties", "jsonc"]);
const LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]);
const LANGUAGE_VERDICTS = new Map<string, string>();
for (const [extensions, verdict] of [
  ["ts tsx mts cts", "all type. no Blood."],
  ["js jsx mjs cjs", "pulse is undefined."],
  ["py pyw pyi", "cold-blooded by nature."],
  ["rs", "iron levels off the charts."],
  ["go", "pulse checked. err != nil."],
  ["java", "mostly caffeine."],
  ["css scss sass less", "pale !important."],
  ["html htm", "no body outside the tags."],
  ["sql", "pulse returned NULL."],
  ["c h", "pulse lost to a bad pointer."],
  ["rb", "red, but only on the surface."],
  ["sh bash zsh", "pulse exited with code 1."],
  ["swift", "pulse unexpectedly nil."],
  ["php", "still alive. somehow."],
]) {
  for (const ext of extensions.split(" ")) LANGUAGE_VERDICTS.set(ext, verdict);
}

export function score(entries: TreeEntry[], repo = ""): Score {
  let bloodBytes = 0;
  let totalBytes = 0;
  let bloodFiles = 0;
  let totalFiles = 0;
  let configs = 0;
  let yaml = 0;
  const locks = new Set<string>();
  const languageBytes = new Map<string, number>();

  for (const entry of entries) {
    if (!isRegularFile(entry) || isExcludedPath(entry.path)) continue;

    const base = entry.path.slice(entry.path.lastIndexOf("/") + 1);
    const ext = extensionOf(base);
    const isBlood = ext === "blood";
    const name = base.toLowerCase();
    if (LOCKFILES.has(name)) {
      if (base === entry.path) locks.add(name.replace("bun.lockb", "bun.lock"));
      continue;
    }
    if (!isBlood && !SOURCE_EXTENSIONS.has(ext)) {
      if (entry.size && entry.size > 0 && (CONFIG.has(ext) ||
          /^(package|tsconfig|jsconfig|composer|deno|.*[.]config)[.]json$/.test(name) ||
          /^\.[a-z]+rc$/.test(name))) {
        configs++;
        if (ext === "yaml" || ext === "yml") yaml++;
      }
      continue;
    }

    const rawSize = entry.size;
    const size =
      typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize > 0
        ? rawSize
        : 0;

    const line = LANGUAGE_VERDICTS.get(ext);
    if (line) languageBytes.set(line, (languageBytes.get(line) ?? 0) + size);
    totalFiles += 1;
    totalBytes += size;
    if (isBlood) {
      bloodFiles += 1;
      bloodBytes += size;
    }
  }

  const result: Score = { bloodBytes, totalBytes, bloodFiles, totalFiles };
  const slug = repo.toLowerCase();
  if (totalBytes > 0 && slug === "anomalyco/blood") {
    result.artwork = "origin";
    result.verdict = "first Blood. the original donor.";
  } else if (configs > 0 && (totalBytes === 0 || (configs > totalFiles && bloodBytes * 100 < totalBytes * 15))) {
    result.artwork = "anemia";
    result.verdict = yaml * 2 > configs ? "anemic. mostly indentation." : "terminal config anemia.";
  } else if (totalBytes > 0) {
    if (slug === "designxdevelop/dxd-percent-blood") result.verdict = "drawing my own blood.";
    else if (slug === "jquery/jquery") {
      result.verdict = "no pulse. try .trigger().";
      result.artwork = "archive";
    } else if (/\b(dracula|vampire|nosferatu)\b/.test(slug)) {
      result.verdict = "suspiciously thirsty.";
      result.artwork = "vampire";
    } else if (bloodBytes === 0) {
      if (locks.size > 1) result.verdict = "chronic dependency clot.";
      else for (const [line, bytes] of languageBytes) {
        if (bytes * 2 > totalBytes) result.verdict = line;
      }
    }
  }
  return result;
}
