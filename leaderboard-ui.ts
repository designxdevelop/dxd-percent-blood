import type { LeaderboardEntry, LeaderboardPayload } from "./leaderboard";

type Sort = "percent" | "checks";

let payload: LeaderboardPayload | undefined;
let sort: Sort = "percent";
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

function setPressed(active: Sort) {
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

function renderTable(body: HTMLElement, entries: LeaderboardEntry[], active: Sort) {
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
    const rank = el("td", "rank", String(index + 1));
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
  body.replaceChildren(table);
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
  const entries = sort === "percent" ? payload.byPercent : payload.byChecks;
  if (entries.length === 0) {
    body.replaceChildren(el("p", "board-empty", "no blood drawn yet. run a test to put a repo on the board."));
    return;
  }
  renderTable(body, entries, sort);
}

async function load() {
  const id = ++requestId;
  try {
    const response = await fetch("/api/leaderboard", {
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json() as LeaderboardPayload;
    if (id !== requestId) return;
    if (!data || !Array.isArray(data.byPercent) || !Array.isArray(data.byChecks)) {
      throw new Error("Bad leaderboard payload");
    }
    payload = data;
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
    sort = "percent";
    setPressed(sort);
    render();
  });
  checks?.addEventListener("click", () => {
    sort = "checks";
    setPressed(sort);
    render();
  });
  window.addEventListener("blood:leaderboard-updated", () => {
    void load();
  });
  setPressed(sort);
  render();
  void load();
}
