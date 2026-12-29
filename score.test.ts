import { describe, expect, test } from "bun:test";
import { score, type TreeEntry } from "./score";

function blob(path: string, size?: number, mode = "100644"): TreeEntry {
  return size === undefined
    ? { path, type: "blob", mode }
    : { path, type: "blob", mode, size };
}

function dir(path: string): TreeEntry {
  return { path, type: "tree", mode: "040000" };
}

describe("score", () => {
  test("returns zeros for an empty tree", () => {
    expect(score([])).toEqual({
      bloodBytes: 0,
      totalBytes: 0,
      bloodFiles: 0,
      totalFiles: 0,
    });
  });

  test("counts Blood against recognized source files in a mixed repo", () => {
    const entries: TreeEntry[] = [
      dir("src"),
      dir("script"),
      blob("src/app.ts", 100),
      blob("src/view.tsx", 50),
      blob("src/index.blood", 30),
      blob("src/legacy.BLOOD", 10),
      blob("script/run.sh", 20, "100755"),
      blob("web/style.css", 25),
      blob("main.py", 40),
      blob("lib/util.go", 60),
      blob("src/lib.rs", 35),
      // Not source or binary: ignored, but still present in the tree.
      blob("README.md", 1000),
      blob("package.json", 500),
      blob("assets/logo.png", 2000),
      blob("docs/guide.pdf", 3000),
      blob("src/unknown.xyz", 10),
      // Dependencies and build output.
      blob("node_modules/pkg/index.js", 400),
      blob("vendor/lib/a.c", 300),
      blob("third_party/z.c", 200),
      blob("Pods/Lib/Pod.swift", 150),
      blob(".venv/lib/a.py", 120),
      blob("src/dist/gen.js", 110),
      blob("build/out.js", 90),
      blob("target/debug/main.rs", 80),
      blob("coverage/report.js", 70),
      blob(".yarn/plugin.js", 60),
      blob("src/generated/types.ts", 50),
      blob("src/__generated__/x.ts", 40),
      blob("src/__pycache__/x.py", 30),
      blob("src/foo.egg-info/x.py", 20),
      // Minified and obviously generated files.
      blob("src/app.min.js", 500),
      blob("src/app-min.css", 400),
      blob("src/bundle.js", 300),
      blob("src/vendor.chunk.ts", 200),
      blob("src/api.generated.ts", 100),
      blob("src/types.gen.ts", 100),
      blob("lib/foo.pb.go", 100),
      blob("lib/foo.pb.h", 100),
      blob("service_pb2.py", 100),
      blob("service_pb2_grpc.py", 100),
      blob("lib/model.g.dart", 100),
      blob("lib/model.freezed.dart", 100),
      blob("src/Form.Designer.cs", 100),
      // Symlinks and submodules are never regular files.
      blob("src/link.blood", 40, "120000"),
      blob("src/link.ts", 40, "120000"),
      { path: "sub", type: "commit", mode: "160000" },
    ];

    expect(score(entries)).toEqual({
      bloodBytes: 40,
      totalBytes: 370,
      bloodFiles: 2,
      totalFiles: 9,
    });
  });

  test("counts zero-byte and missing-size files as files with zero bytes", () => {
    const entries: TreeEntry[] = [
      blob("empty.blood", 0),
      blob("empty.ts", 0),
      { path: "missing.py", type: "blob", mode: "100644" },
      blob("negative.blood", -5),
    ];

    expect(score(entries)).toEqual({
      bloodBytes: 0,
      totalBytes: 0,
      bloodFiles: 2,
      totalFiles: 4,
    });
  });

  test("ignores directories, symlinks, submodules, and non-regular modes", () => {
    const entries: TreeEntry[] = [
      dir("src"),
      { path: "dir.blood", type: "tree", mode: "040000" },
      blob("link.blood", 50, "120000"),
      blob("link.ts", 50, "120000"),
      { path: "vendor-module", type: "commit", mode: "160000" },
      blob("sub.blood", 50, "160000"),
      { path: "odd.blood", type: "blob", mode: "040000", size: 50 },
      { path: "tree-blob.blood", type: "tree", mode: "100644", size: 50 },
    ];

    expect(score(entries)).toEqual({
      bloodBytes: 0,
      totalBytes: 0,
      bloodFiles: 0,
      totalFiles: 0,
    });
  });

  test("keeps lookalike names that are not actually generated or dependency paths", () => {
    const entries: TreeEntry[] = [
      blob("src/admin.js", 10),
      blob("src/gen.ts", 10),
      blob("src/builder.ts", 10),
      blob("src/generate.ts", 10),
      blob("src/pb.ts", 10),
      blob("src/node_modules_helper.ts", 10),
      blob("src/vendorized/a.py", 10),
    ];

    expect(score(entries)).toEqual({
      bloodBytes: 0,
      totalBytes: 70,
      bloodFiles: 0,
      totalFiles: 7,
      verdict: "all type. no Blood.",
    });
  });

  test("recognizes broad languages and is case-insensitive about extensions", () => {
    const extensions = [
      "js", "jsx", "mjs", "cjs", "ts", "tsx", "TS",
      "py", "PY", "rb", "go", "rs", "java", "kt", "kts", "scala",
      "swift", "c", "h", "cc", "cpp", "hpp", "cs", "php", "lua",
      "dart", "ex", "exs", "erl", "hs", "clj", "ml", "nim", "zig",
      "jl", "sh", "bash", "zsh", "fish", "ps1", "bat", "sql",
      "html", "css", "scss", "vue", "svelte", "astro",
      "graphql", "proto", "tf", "nix", "sol", "asm", "r", "v", "sv",
    ];
    const entries = extensions.map((ext, i) => blob(`src/f${i}.${ext}`, 2));
    entries.push(blob("src/Main.Blood", 7));

    expect(score(entries)).toEqual({
      bloodBytes: 7,
      totalBytes: extensions.length * 2 + 7,
      bloodFiles: 1,
      totalFiles: extensions.length + 1,
    });
  });

  test("ignores Blood and source files inside excluded directories", () => {
    const entries: TreeEntry[] = [
      blob("node_modules/x/index.blood", 100),
      blob("vendor/x/a.blood", 100),
      blob("dist/app.blood", 100),
    ];

    expect(score(entries)).toEqual({
      bloodBytes: 0,
      totalBytes: 0,
      bloodFiles: 0,
      totalFiles: 0,
    });
  });
});

describe("diagnoses", () => {
  test("YAML counts toward the diagnosis only", () => {
    const files = [blob("ci.YML", 12), blob("deploy.yaml", 4)];
    expect(score(files).verdict).toBe("anemic. mostly indentation.");
    expect(score([...files, blob("app.py", 30)])).toEqual({
      totalBytes: 30, totalFiles: 1, bloodBytes: 0, bloodFiles: 0,
      verdict: "anemic. mostly indentation.", artwork: "anemia",
    });
    expect(score([...files, blob("app.blood", 30)]).verdict).toBeUndefined();
    expect(score([blob("a.toml", 1), blob("settings.ini", 2)]).verdict).toBe("terminal config anemia.");
  });

  test("excluded files and empty config do not trigger anemia", () => {
    expect(score([blob("vendor/x.yml", 2), blob("ci.yml", 0), blob("pnpm-lock.yaml", 5),
      blob("data.json", 15), blob("link.yaml", 2, "120000")]).verdict).toBeUndefined();
  });

  test("language variants combine by bytes, ties and mixed Blood keep the default", () => {
    const files = [blob("a.ts", 3), blob("b.TSX", 3)];
    expect(score([...files, blob("c.js", 5)]).verdict).toBe("all type. no Blood.");
    expect(score([...files, blob("c.js", 6)]).verdict).toBeUndefined();
    expect(score([...files, blob("c.blood", 1)]).verdict).toBeUndefined();
  });

  test("the original donor keeps its actual score and only matches the official repo", () => {
    const files = [blob("main.blood", 83), blob("main.c", 17)];
    expect(score(files, "AnomalyCo/Blood")).toEqual({
      bloodBytes: 83, totalBytes: 100, bloodFiles: 1, totalFiles: 2,
      artwork: "origin", verdict: "first Blood. the original donor.",
    });
    expect(score(files, "anomalyco/blood-web").artwork).toBeUndefined();
    expect(score(files, "fork/blood").artwork).toBeUndefined();
    expect(score([], "anomalyco/blood").artwork).toBeUndefined();
  });

  test("bag artwork follows the repository and respects config precedence", () => {
    const files = [blob("main.ts", 20)];
    expect(score(files, "jQuery/jquery").artwork).toBe("archive");
    expect(score(files, "org/dracula-theme").artwork).toBe("vampire");
    expect(score(files, "org/vampirebat").artwork).toBeUndefined();
    expect(score([blob("ci.yml", 1)], "org/dracula").artwork).toBe("anemia");
  });

  test("repo jokes and competing root locks take priority over language", () => {
    const files = [blob("index.js", 30), blob("yarn.lock", 10)];
    expect(score([...files, blob("example/bun.lock", 1)]).verdict).toBe("pulse is undefined.");
    expect(score([...files, blob("bun.lock", 1)]).verdict).toBe("chronic dependency clot.");
    expect(score(files, "jQuery/jquery").verdict).toBe("no pulse. try .trigger().");
    expect(score(files, "org/dracula-theme").verdict).toBe("suspiciously thirsty.");
    expect(score(files, "designxdevelop/dxd-percent-blood").verdict).toBe("drawing my own blood.");
  });
});
