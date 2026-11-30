// When a claude-reports page opens and another tab already shows the same report, close the
// new tab, bring the old one (and its window) forward, and reload it so it shows the latest
// reply. host_permissions cover only 127.0.0.1 (all ports, for live previews below), so
// Chrome reveals the URLs of local tabs and no others; this script can't see or touch any
// other site.

const REPORT = /^http:\/\/(?:127\.0\.0\.1|localhost):47823\/r\/([A-Za-z0-9-]+)(?:[?#].*)?$/;
const PATTERNS = ["http://127.0.0.1:47823/r/*", "http://localhost:47823/r/*"];
const handled = new Set(); // tabs already dealt with: onCreated and onUpdated both fire

async function dedupe(tabId, url) {
  const m = REPORT.exec(url || "");
  if (!m || handled.has(tabId)) return;
  handled.add(tabId);
  setTimeout(() => handled.delete(tabId), 5000);
  const tabs = await chrome.tabs.query({ url: PATTERNS });
  const same = tabs
    .filter((t) => t.id !== tabId && REPORT.exec(t.url || t.pendingUrl || "")?.[1] === m[1])
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (!same.length) return;
  const keep = same[0];
  try {
    // Close the new tab first: reloading the kept one fires onUpdated too, and the new tab
    // must be gone by then so it can't be mistaken for the duplicate.
    await chrome.tabs.remove(tabId);
  } catch (_) {
    return; // already closed
  }
  handled.add(keep.id);
  setTimeout(() => handled.delete(keep.id), 5000);
  await chrome.tabs.update(keep.id, { active: true });
  await chrome.windows.update(keep.windowId, { focused: true });
  await chrome.tabs.reload(keep.id);
}

chrome.tabs.onCreated.addListener((tab) => dedupe(tab.id, tab.pendingUrl || tab.url));
chrome.tabs.onUpdated.addListener((tabId, info) => { if (info.url) dedupe(tabId, info.url); });

// ---------------------------------------------------------------- live-preview.nvim
// One tab per live preview too. Each nvim serves its preview on its own random 127.0.0.1
// port, so "the same preview" means the same origin. When a tab is opened from outside
// Chrome (no opener: `<leader>mp` launching the browser) and another tab already shows that
// origin, close the new tab and point the old one at the requested file instead.
// A port only counts as a preview if it answers GET /__lp/ping with "live-preview.nvim"
// (added by the nvim config), so tabs of other local servers are left alone. Tabs opened
// from a page (ctrl/middle-click on a link) have an opener and are never touched.

const PREVIEW = /^http:\/\/127\.0\.0\.1:(\d+)\//;
const REPORT_PORT = "47823";
const fresh = new Set(); // externally opened tabs, briefly, so onUpdated can catch their URL

async function isPreviewServer(origin) {
  try {
    const r = await fetch(origin + "/__lp/ping", { cache: "no-store" });
    return r.ok && (await r.text()) === "live-preview.nvim";
  } catch (_) {
    return false;
  }
}

async function dedupePreview(tabId, url) {
  const m = PREVIEW.exec(url || "");
  if (!m || m[1] === REPORT_PORT || handled.has(tabId)) return;
  handled.add(tabId);
  setTimeout(() => handled.delete(tabId), 5000);
  const origin = `http://127.0.0.1:${m[1]}`;
  const same = (await chrome.tabs.query({ url: origin + "/*" }))
    .filter((t) => t.id !== tabId)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (!same.length || !(await isPreviewServer(origin))) return;
  const keep = same[0];
  try {
    await chrome.tabs.remove(tabId);
  } catch (_) {
    return; // already closed
  }
  handled.add(keep.id);
  setTimeout(() => handled.delete(keep.id), 5000);
  await chrome.tabs.update(keep.id, { url, active: true });
  await chrome.windows.update(keep.windowId, { focused: true });
}

chrome.tabs.onCreated.addListener((tab) => {
  if (tab.openerTabId !== undefined) return;
  fresh.add(tab.id);
  setTimeout(() => fresh.delete(tab.id), 10000);
  dedupePreview(tab.id, tab.pendingUrl || tab.url);
});
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (info.url && fresh.has(tabId)) dedupePreview(tabId, info.url);
});
