/** Admin API: same-origin only; the session is an HttpOnly cookie set by /api/admin/login (never readable here). */
export async function api<T = Record<string, unknown>>(path: string, opts: { method?: string; body?: unknown; session?: string } = {}) {
  const res = await fetch(`/api/admin/${path}`, {
    method: opts.method || (opts.body ? "POST" : "GET"),
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  return { status: res.status, data };
}
export const short = (a: string) => (a && a.startsWith("0x") ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
export const fmtPT = (ms: number) => new Date(ms).toLocaleString("en-US", { timeZone: "America/Los_Angeles", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit" }) + " PT";
