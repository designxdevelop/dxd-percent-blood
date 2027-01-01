type HookCtx = { push(event: string, data: string): void };

type SessionResponse = {
  configured?: boolean;
  user?: { login?: string } | null;
};

type RepoItem = {
  fullName: string;
  language: string | null;
  fork: boolean;
};

function consumeCheckinFlag(): string {
  try {
    const url = new URL(location.href);
    const flag = url.searchParams.get("checkin") ?? "";
    if (url.searchParams.has("checkin")) {
      url.searchParams.delete("checkin");
      const next = url.pathname + (url.searchParams.toString() ? `?${url.searchParams.toString()}` : "") + url.hash;
      history.replaceState({}, "", next);
    }
    return /^(ok|cancelled|error|unconfigured)$/.test(flag) ? flag : "";
  } catch {
    return "";
  }
}

async function fetchRepos(el: HTMLElement, ctx: HookCtx): Promise<void> {
  try {
    const res = await fetch("/api/repos", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    if (!el.isConnected) return;
    if (res.status === 401) {
      ctx.push("expired", "");
      return;
    }
    let body: { repos?: RepoItem[]; error?: string } | null = null;
    try {
      body = (await res.json()) as { repos?: RepoItem[]; error?: string };
    } catch {
      body = null;
    }
    if (!res.ok) {
      const msg = body?.error || "Could not load your public repos.";
      ctx.push("repos", `${res.status}\n${msg}`);
      return;
    }
    const list = Array.isArray(body?.repos) ? body.repos : [];
    const lines = ["200"];
    for (const r of list) {
      if (!r || typeof r.fullName !== "string") continue;
      const lang = typeof r.language === "string" ? r.language.replace(/[\r\n\t]+/g, " ").trim() : "";
      lines.push(`${r.fullName.replace(/[\r\n\t]+/g, "")}\t${lang}\t${r.fork ? "1" : "0"}`);
    }
    ctx.push("repos", lines.join("\n"));
  } catch {
    if (el.isConnected) ctx.push("repos", "502\nCould not reach the lab server. Try again.");
  }
}

export default {
  async mounted(el: HTMLElement, ctx: HookCtx) {
    const flag = consumeCheckinFlag();
    const isLocal = location.hostname === "127.0.0.1" || location.hostname === "localhost";
    try {
      const res = await fetch("/api/session", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (!el.isConnected) return;
      if (!res.ok) {
        ctx.push("session", `0\n\n${flag}\n${isLocal ? "1" : "0"}`);
        return;
      }
      const data = (await res.json()) as SessionResponse;
      const configured = data?.configured ? "1" : "0";
      const login = typeof data?.user?.login === "string" ? data.user.login.replace(/[\r\n\t]+/g, "") : "";
      ctx.push("session", `${configured}\n${login}\n${flag}\n${isLocal ? "1" : "0"}`);
      if (login) {
        await fetchRepos(el, ctx);
      }
    } catch {
      if (el.isConnected) ctx.push("session", `0\n\n${flag}\n${isLocal ? "1" : "0"}`);
    }
  },

  async onPort(el: HTMLElement, data: string, ctx: HookCtx) {
    if (data === "reload") {
      await fetchRepos(el, ctx);
      return;
    }
    if (data === "logout") {
      try {
        await fetch("/auth/logout", {
          method: "POST",
          credentials: "same-origin",
        });
      } catch {
        // Session state is already cleared locally.
      }
      if (el.isConnected) ctx.push("loggedout", "");
    }
  },
};
