import assert from "node:assert/strict";
import { parseCalendar } from "../api/github.js";
import handler from "../api/github.js";

const html = `
<td tabindex="0" data-ix="1" aria-selected="false" style="width: 10px" data-date="2026-01-04" id="contribution-day-component-0-1" data-level="0" role="gridcell" class="ContributionCalendar-day"></td>
<td tabindex="0" data-ix="45" style="width: 10px" data-date="2026-11-12" id="contribution-day-component-4-45" data-level="4" role="gridcell" class="ContributionCalendar-day"></td>
<td data-date="2026-11-13" id="contribution-day-component-5-45" data-level="1"></td>
<tool-tip style="pointer-events: none;" id="tooltip-a" for="contribution-day-component-0-1" popover="manual" class="sr-only">No contributions on January 4th.</tool-tip>
<tool-tip style="pointer-events: none;" id="tooltip-b" for="contribution-day-component-4-45" popover="manual" class="sr-only">31 contributions on November 12th.</tool-tip>
<tool-tip id="tooltip-c" for="contribution-day-component-5-45">1 contribution on November 13th.</tool-tip>`;

assert.deepEqual(parseCalendar(html), { "2026-11-12": 31, "2026-11-13": 1 });

// handler: two accounts merged, no account names in the answer
const pages = { a: html, b: html.replace("31 contributions", "4 contributions") };
globalThis.fetch = async url => {
  const u = decodeURIComponent(url.split("/users/")[1].split("/")[0]);
  const y = url.match(/from=(\d{4})/)[1];
  return { ok: true, text: async () => (y === "2026" ? pages[u] : "") };
};
process.env.GITHUB_USERS = "a, b";
delete process.env.GITHUB_TOKEN;
let out, headers = {};
const res = { setHeader: (k, v) => (headers[k] = v), status: c => ({ json: j => (out = { c, j }) }) };
await handler({}, res);
assert.equal(out.c, 200);
assert.deepEqual(out.j.days, { "2026-11-12": 35, "2026-11-13": 2 });
assert.equal(out.j.complete, true);
assert.ok(!JSON.stringify(out.j).includes('"a"') && !JSON.stringify(out.j).includes('"b"'));
assert.match(headers["Cache-Control"], /s-maxage=86400/);

// all fetches failing -> 502, not cached
globalThis.fetch = async () => ({ ok: false, status: 500, text: async () => "" });
await handler({}, res);
assert.equal(out.c, 502);
assert.equal(headers["Cache-Control"], "no-store");
console.log("all tests passed");
