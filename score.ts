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

export function score(entries: TreeEntry[]): Score {
  let bloodBytes = 0;
  let totalBytes = 0;
  let bloodFiles = 0;
  let totalFiles = 0;

  for (const entry of entries) {
    if (!isRegularFile(entry) || isExcludedPath(entry.path)) continue;

    const base = entry.path.slice(entry.path.lastIndexOf("/") + 1);
    const ext = extensionOf(base);
    const isBlood = ext === "blood";
    if (!isBlood && !SOURCE_EXTENSIONS.has(ext)) continue;

    const rawSize = entry.size;
    const size =
      typeof rawSize === "number" && Number.isFinite(rawSize) && rawSize > 0
        ? rawSize
        : 0;

    totalFiles += 1;
    totalBytes += size;
    if (isBlood) {
      bloodFiles += 1;
      bloodBytes += size;
    }
  }

  return { bloodBytes, totalBytes, bloodFiles, totalFiles };
}
