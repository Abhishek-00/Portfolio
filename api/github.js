// Daily GitHub activity for the portfolio.
// Reads the public contribution calendar of each account in GITHUB_USERS, adds the
// accounts together day by day, and returns ONLY the combined counts. Account names
// and per-account numbers never leave this function.
// Vercel's CDN caches the answer for a day (s-maxage), so GitHub is read about once daily.

const FIRST_YEAR = 2024;

export function parseCalendar(html) {
  const ids = {};
  for (const m of html.matchAll(/<td\b[^>]*>/g)) {
    const tag = m[0];
    const date = (tag.match(/data-date="(\d{4}-\d{2}-\d{2})"/) || [])[1];
    const id = (tag.match(/\bid="([^"]+)"/) || [])[1];
    if (date && id) ids[id] = date;
  }
  const days = {};
  for (const m of html.matchAll(/<tool-tip\b[^>]*\bfor="([^"]+)"[^>]*>([^<]*)<\/tool-tip>/g)) {
    const date = ids[m[1]];
    const c = m[2].trim().match(/^(\d[\d,]*|No) contributions?/);
    if (!date || !c || c[1] === "No") continue;
    days[date] = Number(c[1].replace(/,/g, ""));
  }
  return days;
}

async function fetchYear(user, year) {
  const url = `https://github.com/users/${encodeURIComponent(user)}/contributions?from=${year}-01-01&to=${year}-12-31`;
  const r = await fetch(url, { headers: { "User-Agent": "portfolio-activity", Accept: "text/html" } });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
  return parseCalendar(await r.text());
}

const GQL = `query($login:String!,$from:DateTime!,$to:DateTime!){user(login:$login){contributionsCollection(from:$from,to:$to){
  totalCommitContributions totalPullRequestContributions totalPullRequestReviewContributions totalIssueContributions}}}`;

// Optional: totals of commits, pull requests, reviews and issues, summed over all accounts.
// Needs GITHUB_TOKEN: a fine-grained token from the PERSONAL account with no repository access.
// It sees public activity only; private work shows up in the daily counts, not here.
async function fetchTotals(users, years, token) {
  const sum = { commits: 0, pullRequests: 0, reviews: 0, issues: 0 };
  const now = new Date();
  const calls = users.flatMap(login => years.map(async y => {
    const to = y === now.getUTCFullYear() ? now.toISOString() : `${y}-12-31T23:59:59Z`;
    const r = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `bearer ${token}`, "Content-Type": "application/json", "User-Agent": "portfolio-activity" },
      body: JSON.stringify({ query: GQL, variables: { login, from: `${y}-01-01T00:00:00Z`, to } }),
    });
    const j = await r.json();
    const c = j?.data?.user?.contributionsCollection;
    if (!c) throw new Error("no data");
    sum.commits += c.totalCommitContributions;
    sum.pullRequests += c.totalPullRequestContributions;
    sum.reviews += c.totalPullRequestReviewContributions;
    sum.issues += c.totalIssueContributions;
  }));
  await Promise.all(calls);
  return sum;
}

export default async function handler(req, res) {
  const users = (process.env.GITHUB_USERS || "Abhishek-00").split(",").map(s => s.trim()).filter(Boolean);
  const now = new Date();
  const years = [];
  for (let y = FIRST_YEAR; y <= now.getUTCFullYear(); y++) years.push(y);

  const results = await Promise.allSettled(users.flatMap(u => years.map(y => fetchYear(u, y))));
  const days = {};
  let ok = 0;
  for (const r of results) {
    if (r.status !== "fulfilled") continue;
    ok++;
    for (const [d, n] of Object.entries(r.value)) days[d] = (days[d] || 0) + n;
  }
  if (!ok) {
    res.setHeader("Cache-Control", "no-store");
    res.status(502).json({ error: "GitHub could not be reached" });
    return;
  }

  let stats = null;
  if (process.env.GITHUB_TOKEN) {
    try { stats = await fetchTotals(users, years, process.env.GITHUB_TOKEN); } catch { stats = null; }
  }

  const complete = ok === results.length;
  res.setHeader("Cache-Control", complete
    ? "public, s-maxage=86400, stale-while-revalidate=86400"
    : "public, s-maxage=600");
  const sorted = Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)));
  res.status(200).json({ updated: now.toISOString(), complete, days: sorted, stats });
}
