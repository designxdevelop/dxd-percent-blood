import type { RateLimitNotice } from "./analyze";
import type { LeaderboardEntry, LeaderboardPayload, LeaderboardSort } from "./leaderboard";

const PAGE_SIZE = 10;

let payload: LeaderboardPayload | undefined;
let sort: LeaderboardSort = "percent";
let page = 1;
let requestId = 0;

const number = new Intl.NumberFormat("en-US");

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many;
}

function formatCooldown(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return `${s}s`;
  return `${Math.ceil(s / 60)}m`;
}

function setNotice(text: string) {
  const notice = document.getElementById("board-notice");
  if (!notice) return;
  notice.textContent = text;
  notice.hidden = !text;
}

function setPressed(active: LeaderboardSort) {
  const percent = document.getElementById("sort-percent");
  const checks = document.getElementById("sort-checks");
  if (percent) percent.setAttribute("aria-pressed", String(active === "percent"));
  if (checks) checks.setAttribute("aria-pressed", String(active === "checks"));
}

function statText(data: LeaderboardPayload): string {
  if (data.repos === 0) return "no specimens yet.";
  const repos = `${number.format(data.repos)} ${plural(data.repos, "repo", "repos")}`;
  const checks = `${number.format(data.checks)} ${plural(data.checks, "check", "checks")}`;
  return `${repos} · ${checks}`;
}

function renderTable(entries: LeaderboardEntry[], active: LeaderboardSort, startRank: number): HTMLElement {
  const table = el("table", "board-table");
  const caption = el("caption", "sr", active === "percent"
    ? "Public repositories ranked by highest Blood percentage."
    : "Public repositories ranked by number of checks.");
  table.append(caption);

  const thead = el("thead");
  const headRow = el("tr");
  const rankHead = el("th", "rank", "#");
  rankHead.scope = "col";
  const repoHead = el("th", "repo", "repository");
  repoHead.scope = "col";
  const typeHead = el("th", "type-col", "type");
  typeHead.scope = "col";
  const pctHead = el("th", "num pct", "blood");
  pctHead.scope = "col";
  const checksHead = el("th", "num checks", "checks");
  checksHead.scope = "col";
  headRow.append(rankHead, repoHead, typeHead, pctHead, checksHead);
  thead.append(headRow);

  const tbody = el("tbody");
  entries.forEach((entry, index) => {
    const row = el("tr");
    const rank = el("td", "rank", String(startRank + index));
    const repoCell = el("td", "repo");
    const link = el("a", undefined, entry.repo);
    link.href = `https://github.com/${entry.repo}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    repoCell.append(link);
    const typeCell = el("td", "type-col");
    const badge = el("span", "type", entry.bloodType);
    typeCell.append(badge);
    const pct = el("td", "num pct", entry.percent);
    const checks = el("td", "num checks", `${number.format(entry.checks)}×`);
    checks.title = `${entry.checks} ${plural(entry.checks, "check", "checks")}`;
    row.append(rank, repoCell, typeCell, pct, checks);
    tbody.append(row);
  });

  table.append(thead, tbody);
  return table;
}

function renderPager(data: LeaderboardPayload): HTMLElement {
  const nav = el("nav", "board-pager");
  nav.setAttribute("aria-label", "Leaderboard pages");

  const prev = el("button", "pager-btn", "← prev");
  prev.type = "button";
  prev.disabled = data.page <= 1;
  prev.addEventListener("click", () => {
    if (page > 1) {
      page -= 1;
      void load();
    }
  });

  const info = el("span", "pager-info", `page ${number.format(data.page)} of ${number.format(data.totalPages)}`);

  const next = el("button", "pager-btn", "next →");
  next.type = "button";
  next.disabled = data.page >= data.totalPages;
  next.addEventListener("click", () => {
    if (page < data.totalPages) {
      page += 1;
      void load();
    }
  });

  nav.append(prev, info, next);
  return nav;
}

function render() {
  const body = document.getElementById("board-body");
  const stats = document.getElementById("board-stats");
  if (!body) return;

  if (!payload) {
    body.replaceChildren(el("p", "board-empty", "loading the blood bank…"));
    return;
  }
  if (stats) stats.textContent = statText(payload);
  if (payload.entries.length === 0) {
    body.replaceChildren(el("p", "board-empty", "no blood drawn yet. run a test to put a repo on the board."));
    return;
  }
  const startRank = (payload.page - 1) * payload.pageSize + 1;
  const nodes: HTMLElement[] = [renderTable(payload.entries, payload.sort, startRank)];
  if (payload.totalPages > 1) nodes.push(renderPager(payload));
  body.replaceChildren(...nodes);
}

async function load() {
  const id = ++requestId;
  try {
    const params = new URLSearchParams({
      sort,
      page: String(page),
      pageSize: String(PAGE_SIZE),
    });
    const response = await fetch(`/api/leaderboard?${params.toString()}`, {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json() as LeaderboardPayload;
    if (id !== requestId) return;
    if (!data || !Array.isArray(data.entries)) {
      throw new Error("Bad leaderboard payload");
    }
    payload = data;
    page = data.page;
    render();
  } catch {
    if (id !== requestId) return;
    const body = document.getElementById("board-body");
    const stats = document.getElementById("board-stats");
    if (stats && !payload) stats.textContent = "public specimens, ranked.";
    if (body && !payload) {
      body.replaceChildren(el("p", "board-empty", "leaderboard unavailable right now. your test still works."));
    }
  }
}

if (typeof document !== "undefined" && document.getElementById("leaderboard")) {
  const percent = document.getElementById("sort-percent");
  const checks = document.getElementById("sort-checks");
  percent?.addEventListener("click", () => {
    if (sort === "percent") return;
    sort = "percent";
    page = 1;
    setPressed(sort);
    void load();
  });
  checks?.addEventListener("click", () => {
    if (sort === "checks") return;
    sort = "checks";
    page = 1;
    setPressed(sort);
    void load();
  });
  window.addEventListener("blood:leaderboard-updated", () => {
    setNotice("");
    void load();
  });
  window.addEventListener("blood:leaderboard-rate-limited", (event) => {
    const detail = (event as CustomEvent<RateLimitNotice>).detail;
    if (!detail) return;
    const wait = formatCooldown(detail.retryAfter);
    if (detail.scope === "client") {
      setNotice(`leaderboard check limit reached — try again in ${wait}.`);
    } else {
      setNotice(`${detail.repo} was already counted recently — next count in ${wait}.`);
    }
  });
  setPressed(sort);
  render();
  void load();
}
