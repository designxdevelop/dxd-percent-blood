# Percent Blood

[Draw blood](https://blood.designxdevelop.com/) from any public GitHub URL or `owner/repo`.

![Percent Blood — a blood test for GitHub repos](public/og.png)

## Run locally

Use Blood 0.0.24, a matching `wasm-ld` (LLVM 21 here), Git 2.49+ and Bun 1.4.5.
Set `BLOOD_WASM_LD` if the linker isn't on your PATH.

```sh
bun start
```

Open http://127.0.0.1:4367. The first build downloads a pinned
[blood-web](https://github.com/anomalyco/blood-web) checkout to `.blood-web/`.
No credentials or npm dependencies required. After editing Blood, run
`bun run build` and refresh. Restart Bun after changes to the server.

## What counts

`100 × .blood bytes / recognized source bytes`, including Blood in the denominator.
We request repository metadata and the recursive Git tree for the default branch
from `api.github.com`. We use regular blob sizes, never clone the submitted repo,
read file contents or run its code. Branches, tags and subfolders in the URL
are unsupported. Use the current canonical URL; redirects are refused.

`score.ts` lists extensions and path exclusions. Tests and examples count.
Common dependency, vendor, generated and build paths, minified bundles,
symlinks, submodules, unknown extensions, docs and binary formats are skipped.
This is a filename heuristic: mislabeled binaries and custom generated paths can
slip through. It doesn't apply `.gitattributes`. Empty or truncated samples get
no percentage. GitHub normally allows 60 unauthenticated requests per IP per hour,
roughly 30 complete tests. The tab keeps up to 32 successful results in memory
for five minutes. Reload the page to force a fresh read.

## Optional GitHub OAuth ("lab check-in")

Visitors can test public repos without signing in. To enable the optional
"lab check-in" GitHub OAuth flow (pick from your personal and organization
public repos + 5,000 req/hr authenticated quota, read-only `read:org` scope):

1. Register a GitHub OAuth App with callback URL:
   - Local: `http://127.0.0.1:4367/auth/github/callback`
   - Production: `https://blood.designxdevelop.com/auth/github/callback`
2. Set `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` (and optionally
   `SESSION_SECRET` for independent cookie key rotation) in `.env` for local
   `bun start` or as Cloudflare Worker secrets for production.

Sessions are stored in an AES-256-GCM encrypted, `HttpOnly`, `SameSite=Lax`
cookie (`__Host-pb_session` on HTTPS). The OAuth token never enters browser JS.

## Implementation and checks

`app/` is a Blood WebAssembly island: `web.View` renders the UI, blood-web
hooks handle GitHub analysis (`analyze.ts`) and optional lab check-in
(`checkin.ts`), and Blood computes and formats the percentage. `bridge.blood`
adapts the framework's CRUD example (MIT, `LICENSE.blood-web`). `oauth.ts`
implements the shared OAuth + authenticated API routes used by both the local
Bun server (`server.ts`) and the Cloudflare Worker (`worker.ts`). Signed-out
tests talk directly from the browser to GitHub without credentials. `build.sh`
embeds `liquid.frag` in the island; the WebGL2 surface follows the count with a
damped response to pointer movement. Reduced motion freezes the shader. An SVG
provides the fill without WebGL2. `ink.blood` generates the print texture.
OpenMono and Anton come from blood-lang.org; their OFL notices are in `public/`.

```sh
bun run build
blood check app
blood lint app
blood test app --engine native
bun test github.test.ts oauth.test.ts leaderboard.test.ts score.test.ts analytics.test.ts
```

For a production build check, install Node.js and run `npm ci`, then:

```sh
bun run build:cf
npx cf deploy --prebuilt --dry-run
```

The checked-in domain is specific to Design X Develop; change it and the social
metadata for forks.

## Leaderboard

Every completed test posts its public `owner/repo`, blood bytes and source bytes
to `POST /api/checks`. The Worker records the check count and keeps the highest
Blood percentage ever measured for that repo. To prevent spamming a repo up the
"most checked" board, `POST /api/checks` enforces a 10-minute cooldown per
visitor per repo and a burst limit of 20 counted checks per 10 minutes per
visitor, returning `429` with `Retry-After` when exceeded. The browser also
skips redundant check posts during the cooldown while still displaying results.
`GET /api/leaderboard` returns a paginated slice (`sort=percent|checks`, `page`,
`pageSize`, defaulting to 10 per page) plus overall totals. The page shows both
orderings with pagination. Repo names are matched case-insensitively. Failed
tests and repositories with no measurable source are not added. Locally, the Bun
server keeps the same data in `.data/leaderboard.sqlite`; production uses D1
(`blood-leaderboard`) and the Worker in `worker.ts`. The first production deploy
provisions the `blood-leaderboard` database if it does not exist, and the Worker
creates its tables on first use.

## Optional production analytics

Set `PUBLIC_POSTHOG_TOKEN` to the browser project token and `PUBLIC_POSTHOG_REGION`
to `us` or `eu` before building. Never use a personal API key. With no project
token, on localhost, or with Do Not Track or Global Privacy Control, capture is off.

The production page sends `$pageview` once per load and gives each load a new
random ID. Unique IDs count page loads, not unique people. Use `/#qa` when
testing production and exclude events with `verification = true`. The analysis hook
sends `blood_test_started` and one `blood_test_completed` or `blood_test_failed`
per nonempty submission, including cache hits. Filter `app = percent-blood`.
Break down by `source` (manual, example or picker), `result` (zero, mixed or pure) or
failure `status` (204 means no measurable code). `duration_ms` excludes animation.
The completion rate is completed events divided by starts. No repo, branch, input
text, cookies, session replay or person profiles are collected by the PostHog
integration. The public leaderboard is separate from PostHog and stores only the
public repo name, check count, best blood/source byte totals, last-checked time,
and short-lived keyed hashes of client IPs used solely to enforce check rate
limits (pruned automatically once expired); the app never stores raw IP
addresses or pasted URLs.
