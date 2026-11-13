// The radio web page's functions under Node, from the page's <script id="lib">, with the English strings from the
// prototype's table: the RDS rendering on a state as GET /api/state sends it (radio/test/rds/state-99.5.json, the
// fields decoded from the 99.5 MHz bench capture), the Radio, Settings and Screen views by the location hash, the
// Screen view's PBM reader and drawing, the header clock, the Time card and its controls posting /api/time, and the
// frequency guide: the Radio view's table, the Settings > Guide card's update against a fake manifest and table, and
// From file; GET /api/strings and /api/state tried again after a failure; the event stream's events and its reopening after an error answer or 5 s of silence; the Firmware card's Check for update and its line from GET /api/firmware;
// the Scan card: starting and cancelling a scan, a refusal's reason, its buttons while one runs, the frequency display following it, the
// progress line, the result table and a row press tuning, the last scan's rows dimmed until a new scan's first result.
//
//   node test_page.js ROOT
"use strict";
process.env.TZ = "Europe/Oslo";  // the browser's zone for the local times
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = process.argv[2];
const page = fs.readFileSync(path.join(root, "radio/components/web/page/index.html"), "utf8");
const lib = page.match(/<script id="lib">([\s\S]*?)<\/script>/);
assert(lib, 'no <script id="lib"> in the page');
const ctx = vm.createContext({});
vm.runInContext(lib[1] + "\n;Object.assign(globalThis, { rdsHtml, showView, clockHtml, timeHtml, ageText, bindTime, " +
  "daysText, guideRows, renderGuide, guideInfoText, sha256, updateGuide, sendGuide, GUIDE_BASE, openEvents, " +
  "firmwareText, checkFirmware, getJson, scanText, scanRows, renderScan, showScan, freqShown, bindScan, pbm, drawScreen, queueInput, inputSender });", ctx);
// The page's other script must at least compile.
for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(m[1]);

const proto = fs.readFileSync(path.join(root, "radio/ui/prototype.html"), "utf8");
const en = JSON.parse(proto.match(/const STRINGS = (\{[\s\S]*?\n\});\n/)[1]).en;
const t = k => en[k] || k;

const state = JSON.parse(fs.readFileSync(path.join(root, "radio/test/rds/state-99.5.json"), "utf8"));
let checks = 0;
function eq(got, want, what) {
  checks++;
  assert.strictEqual(got, want, what);
}

const html = ctx.rdsHtml(state.rds, state.hz, t);
eq(html, '<div class="ps">NYHETER</div><div class="rt">METRO gir deg nasjonale nyheter</div>' +
  '<div class="meta"><span class="tag">News</span><span class="tag">TP</span><span class="mono">PI F395</span></div>' +
  '<div class="meta af">Also on <a href="#" data-hz="88400000">88.4</a> <a href="#" data-hz="90900000">90.9</a> ' +
  '<a href="#" data-hz="99000000">99.0</a> <a href="#" data-hz="102900000">102.9</a> ' +
  '<a href="#" data-hz="104600000">104.6</a> <a href="#" data-hz="105800000">105.8</a> ' +
  '<a href="#" data-hz="106600000">106.6</a> <a href="#" data-hz="107000000">107.0</a> ' +
  '<a href="#" data-hz="107900000">107.9</a></div>', "Metro: PS, RT, chips and the AF list without 99.5");

const r = state.rds;
eq(ctx.rdsHtml({ ...r, ta: true }, state.hz, t).includes('<span class="tag on">TP</span>'), true, "TP lit during TA");
eq(ctx.rdsHtml({ ...r, tp: false }, state.hz, t).includes(">TP<"), false, "no TP chip without TP");
eq(ctx.rdsHtml({ ...r, pty: 0, pi: null, tp: false, af: [state.hz] }, state.hz, t),
  '<div class="ps">NYHETER</div><div class="rt">METRO gir deg nasjonale nyheter</div>', "no chips, no other frequencies");
eq(ctx.rdsHtml({ ...r, sync: false }, state.hz, t), '<div class="nosig">RDS: searching</div>', "searching");
eq(ctx.rdsHtml(null, 6070000, t), "", "outside FM");
eq(ctx.rdsHtml({ ...r, ps: "A&B <i>", rt: '"€"', af: [531000, 99500000] }, state.hz, t),
  '<div class="ps">A&amp;B &lt;i&gt;</div><div class="rt">&quot;€&quot;</div>' +
  '<div class="meta"><span class="tag">News</span><span class="tag">TP</span><span class="mono">PI F395</span></div>' +
  '<div class="meta af">Also on <span>531k</span></div>', "text escaped; MW frequency as text");
// The three views, switched by the location hash.
function el(view) {
  const cls = new Set();
  return { hidden: false, dataset: { view }, classList: { toggle: (c, on) => (on ? cls.add(c) : cls.delete(c)), has: c => cls.has(c) } };
}
const views = { radio: el(), settings: el(), screen: el(), links: [el("radio"), el("settings"), el("screen")] };
const shown = () => ["radio", "settings", "screen"].filter(v => !views[v].hidden).join();
const marked = () => views.links.filter(a => a.classList.has("on")).map(a => a.dataset.view).join();
eq(ctx.showView("#settings", views), "settings", "#settings shows Settings");
eq(shown() + "|" + marked(), "settings|settings", "only the Settings view shown, its link marked");
eq(ctx.showView("#screen", views), "screen", "#screen shows Screen");
eq(shown() + "|" + marked(), "screen|screen", "only the Screen view shown, its link marked");
for (const h of ["", "#", "#radio", "#other"]) {
  eq(ctx.showView(h, views), "radio", `hash '${h}' shows Radio`);
  eq(shown(), "radio", `only the Radio view shown for '${h}'`);
}
eq(marked(), "radio", "the Radio link marked");

// The Screen view: GET /api/screen's PBM, read and drawn as 3x3 dots on a 4x4 grid.
{
  const head = Buffer.from("P4\n128 32\n");
  const bits = new Uint8Array(16 * 32);
  bits[0] = 0x80;               // (0, 0)
  bits[1] = 0x40;               // (9, 0)
  bits[13 * 16 + 2] = 0x80;     // (16, 13)
  bits[31 * 16 + 15] = 0x01;    // (127, 31)
  const s = ctx.pbm(new Uint8Array([...head, ...bits]));
  eq(s.w + "x" + s.h, "128x32", "PBM size");
  const lit = [];
  for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) if (s.on(x, y)) lit.push(`${x},${y}`);
  eq(lit.join(" "), "0,0 9,0 16,13 127,31", "PBM pixels");
  eq(ctx.pbm(new Uint8Array([...Buffer.from("P4 128 32\n"), ...bits])) !== null, true, "PBM header with spaces");
  eq(ctx.pbm(new Uint8Array([...head, ...bits.slice(1)])), null, "a short PBM refused");
  eq(ctx.pbm(new Uint8Array([...Buffer.from("P1\n128 32\n"), ...bits])), null, "a plain PBM refused");
  eq(ctx.pbm(new Uint8Array(0)), null, "nothing refused");
  const rects = [];
  const c2d = { fillStyle: "", fillRect(x, y, w, h) { rects.push(`${this.fillStyle} ${x},${y} ${w}x${h}`); } };
  ctx.drawScreen(c2d, s);
  eq(rects.join("|"), "#07090b 0,0 512x128|#e6f4ff 0,0 3x3|#e6f4ff 36,0 3x3|#e6f4ff 64,52 3x3|#e6f4ff 508,124 3x3",
    "background, then a dot per lit pixel");
}

// The knob: turns the same way add up, a turn the other way or a press starts a new line.
{
  const q = [];
  for (const l of ["turn 1", "turn 1", "turn 1", "turn -1", "turn -1", "press", "turn 1", "long", "side"])
    ctx.queueInput(q, l);
  eq(q.join("|"), "turn 3|turn -2|press|turn 1|long|side", "input lines merged");
}

// The header: the radio's UTC in the browser's zone (Oslo, UTC+1 in November) and UTC, or `time not set`.
const utc = Date.UTC(2026, 10, 10, 13, 5, 42);
eq(ctx.clockHtml(utc, t), "14:05<small>13:05 UTC</small>", "header with utc_ms");
eq(ctx.clockHtml(null, t), '<span class="nosig">time not set</span>', "header without utc_ms");

// The Time card: UTC, the browser's own clock with its zone, the last sync with its server.
const time = { utc_ms: utc, last_sync_ms: utc - 12 * 60000 - 30000, sync: true, server: "pool.ntp.org" };
eq(ctx.timeHtml(time, utc, utc + 2000, "Europe/Oslo", t),
  '<dl><dt>UTC</dt><dd><span class="mono">13:05:42</span></dd>' +
  '<dt>This browser</dt><dd><span class="mono">14:05:44</span> (Europe/Oslo)</dd>' +
  "<dt>Last sync</dt><dd>12 min ago from pool.ntp.org</dd></dl>", "Time card, synced 12 min ago");
eq(ctx.timeHtml({ ...time, last_sync_ms: utc - 3 * 3600000 - 59 * 60000 }, utc, utc, "Europe/Oslo", t)
  .includes("<dd>3 h ago from pool.ntp.org</dd>"), true, "age in whole hours from an hour");
eq(ctx.timeHtml({ ...time, utc_ms: null, last_sync_ms: null }, null, utc, "Europe/Oslo", t),
  '<dl><dt>UTC</dt><dd>time not set</dd><dt>This browser</dt><dd><span class="mono">14:05:42</span> (Europe/Oslo)</dd>' +
  "<dt>Last sync</dt><dd>never</dd></dl>", "Time card, clock not set");

// The switch and the server form post /api/time.
const posts = [];
const form = { sync: { checked: true }, server: { value: " ntp.example.net " }, save: {}, def: {} };
ctx.bindTime(form, (url, body) => posts.push([url, JSON.stringify(body)]));
form.sync.checked = false;
form.sync.onchange();
form.save.onclick();
form.server.onkeydown({ key: "Enter" });
form.server.onkeydown({ key: "a" });
form.def.onclick();
eq(JSON.stringify(posts), JSON.stringify([
  ["/api/time", '{"sync":false}'],
  ["/api/time", '{"server":"ntp.example.net"}'],
  ["/api/time", '{"server":"ntp.example.net"}'],
  ["/api/time", '{"server":""}'],
]), "switch, Save, Enter and Default post /api/time");
// ---- the frequency guide ----
for (const [bits, text] of [[0x1F, "Mo-Fr"], [0x0A, "Tu,Th"], [0x7D, "We-Mo"], [0x60, "Sa,Su"], [0x41, "Mo,Su"],
  [0x61, "Sa-Mo"], [0x55, "Mo,We,Fr,Su"], [0, ""]]) eq(ctx.daysText(bits), text, `days 0x${bits.toString(16)}`);
// The Radio view's table from the state's `guide`, as GET /api/state sends it; text set with textContent only.
const entries = [
  { name: "Channel 292", start: 0, end: 1440, days: 127, irregular: false, language: "D,E", target: "Eu", on_air: true },
  { name: "<b>China</b> & Co", start: 1020, end: 1080, days: 31, irregular: false, language: "R", target: "CAs", on_air: false },
  { name: "SM Radio Dessau", start: 420, end: 840, days: 0, irregular: true, language: "D", target: "Eu", on_air: false },
];
eq(JSON.stringify(ctx.guideRows(entries, t)), JSON.stringify([
  { on: true, cells: ["0000-2400", "daily", "Channel 292", "D,E", "Eu"] },
  { on: false, cells: ["1700-1800", "Mo-Fr", "<b>China</b> & Co", "R", "CAs"] },
  { on: false, cells: ["0700-1400", "irr", "SM Radio Dessau", "D", "Eu"] },
]), "guide rows: time, days, name, language, target");
eq(ctx.guideRows(null, t).length, 0, "no rows in FM");
// A DOM node as far as the table needs: setting textContent replaces the children, as in a browser.
function node(tag) {
  let text = "";
  const n = { tag, children: [], className: "", appendChild(c) { this.children.push(c); } };
  Object.defineProperty(n, "textContent", { get: () => text, set(v) { text = v; n.children = []; } });
  Object.defineProperty(n, "innerHTML", { set() { throw new Error("innerHTML used for guide text"); } });
  return n;
}
const doc = { createElement: node };
const tbody = node("tbody");
tbody.children.push("a stale row");
ctx.renderGuide(tbody, entries, t, doc);
eq(tbody.children.length, 3, "three rows");
eq(tbody.children[0].className + "|" + tbody.children[1].className, "on|", "the on-air row marked");
eq(tbody.children[1].children.map(c => c.textContent).join("|"), "1700-1800|Mo-Fr|<b>China</b> & Co|R|CAs",
  "cells as text, unescaped and not parsed");
eq(ctx.guideInfoText({ season: "B26", entries: 8780, length: 137325, sha256: "ab", source_modified: "2026-10-31T12:00:00Z" }, t),
  "EiBi B26 · 2026-10-31 · 8780 entries", "Settings > Guide line");
eq(ctx.guideInfoText({ entries: 0 }, t), "No guide", "Settings > Guide without a table");

// SHA-256 against Node's own, on the converter's table.
const crypto = require("crypto");
const tableBytes = new Uint8Array(fs.readFileSync(path.join(root, "radio/test/guide/b26.bin")));
const tableSha = crypto.createHash("sha256").update(tableBytes).digest("hex");
eq(ctx.sha256(tableBytes), tableSha, "SHA-256 of the B26 table");
eq(ctx.sha256(new Uint8Array(0)), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", "SHA-256 of nothing");
for (const n of [55, 56, 63, 64, 65]) {
  const b = new Uint8Array(n).fill(97);
  eq(ctx.sha256(b), crypto.createHash("sha256").update(b).digest("hex"), `SHA-256 of ${n} bytes`);
}

// The event stream: the state, guide and scan events each rendered as part of a state; a dropped connection the
// EventSource retries itself shows offline and opens nothing new; one it closed for good (an error answer, such as 503
// with every stream taken) is opened again 5 s later; one with no event for 5 s is closed and a new one opened.
{
  const sources = [], states = [];
  let timers = [], offline = 0, nextTimer = 1;
  class FakeEventSource {
    constructor(url) {
      this.url = url; this.readyState = FakeEventSource.CONNECTING; this.on = {}; this.closed = false; sources.push(this);
    }
    addEventListener(type, fn) { this.on[type] = fn; }
    close() { this.closed = true; this.readyState = FakeEventSource.CLOSED; }
  }
  Object.assign(FakeEventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
  ctx.EventSource = FakeEventSource;
  ctx.setTimeout = (fn, ms) => { const id = nextTimer++; timers.push({ id, fn, ms }); return id; };
  ctx.clearTimeout = id => { timers = timers.filter(x => x.id !== id); };
  const fire = ms => { const x = timers.find(x => x.ms === ms); timers = timers.filter(y => y !== x); x.fn(); };
  const pending = () => timers.map(x => x.ms).join();
  ctx.openEvents(s => states.push(JSON.stringify(s)), () => offline++);
  eq(sources.length + "|" + sources[0].url, "1|/api/events", "one stream opened");
  eq(pending(), "5000", "the silence watch runs from the open");
  sources[0].on.state({ data: '{"hz":99500000}' });
  sources[0].on.guide({ data: '{"guide":[{"name":"Channel 292"}]}' });
  sources[0].on.scan({ data: '{"scope":"all","running":true,"done":3}' });
  sources[0].on.guide({ data: '{"guide":null}' });
  eq(states.join("|"), '{"hz":99500000}|{"guide":[{"name":"Channel 292"}]}|{"scan":{"scope":"all","running":true,"done":3}}' +
    '|{"guide":null}', "the state, guide and scan events rendered as parts of a state");
  eq(pending(), "5000", "each event restarts the one silence watch");
  states.length = 0;
  sources[0].readyState = FakeEventSource.CONNECTING;
  sources[0].onerror();
  eq(offline + "|" + pending() + "|" + sources.length, "1|5000|1", "a dropped connection: offline, the EventSource retries");
  sources[0].readyState = FakeEventSource.CLOSED;
  sources[0].onerror();
  eq(offline + "|" + pending(), "2|5000", "closed for good: offline, a new one in 5 s and no silence watch");
  eq(sources.length, 1, "nothing opened before the 5 s");
  fire(5000);
  eq(sources.length + "|" + sources[1].url, "2|/api/events", "a new stream after 5 s");
  sources[1].on.state({ data: '{"hz":6070000}' });
  eq(states.join(), '{"hz":6070000}', "the new stream's state rendered");
  sources[1].readyState = FakeEventSource.CLOSED;
  sources[1].onerror();
  fire(5000);
  eq(sources.length, 3, "and again after the next refusal");
  // An open stream that goes silent: closed and a new one opened at once, once.
  sources[2].readyState = FakeEventSource.OPEN;
  sources[2].on.state({ data: '{"hz":6070000}' });
  eq(pending(), "5000", "one watch on the open stream");
  fire(5000);
  eq(sources[2].closed + "|" + offline + "|" + sources.length + "|" + sources[3].url, "true|4|4|/api/events",
    "5 s without an event: closed, offline, a new stream");
  eq(pending(), "5000", "the new stream's watch only");
  sources[3].on.scan({ data: '{"running":false}' });
  eq(pending(), "5000", "the new stream heard from");
}

// The update flow against a fake data repository and radio.
const manifest = { format: 1, season: "B26", entries: 8780, length: tableBytes.length, sha256: tableSha,
  source_modified: "2026-10-31T12:00:00Z", csv: "eibi/sked-b26.csv" };
function repo({ m = manifest, bytes = tableBytes, offline = false, stream = true } = {}) {
  return async url => {
    if (offline) throw new TypeError("Failed to fetch");
    if (url === ctx.GUIDE_BASE + "manifest.json") return { ok: true, json: async () => m };
    if (url === ctx.GUIDE_BASE + "stations.bin") {
      const chunks = [];
      for (let i = 0; i < bytes.length; i += 40000) chunks.push(bytes.slice(i, i + 40000));
      return { ok: true, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
        body: stream ? { getReader: () => ({ read: async () => chunks.length ? { done: false, value: chunks.shift() } : { done: true } }) } : null };
    }
    return { ok: false, status: 404 };
  };
}
async function flow(radio, opts, postOk = true) {
  const log = [], posts = [];
  const io = { fetch: repo(opts), status: s => log.push(s),
    post: async (bytes, sha, progress) => { posts.push([bytes.length, sha]); progress(bytes.length); return postOk ? { ok: true, text: "" } : { ok: false, text: "CRC does not match" }; } };
  const result = await ctx.updateGuide(radio, io, t);
  return { result, log, posts };
}
(async () => {
  // GET /api/strings and /api/state: a failure (no answer, an error status, a body that is not JSON) tried again after
  // 1 s, up to 10 times.
  {
    const saved = ctx.setTimeout;
    const waits = [];
    ctx.setTimeout = (fn, ms) => { waits.push(ms); fn(); };
    const server = answers => {
      const asked = [];
      const get = async url => {
        asked.push(url);
        const a = answers.length ? answers.shift() : "fail";
        if (a === "fail") throw new TypeError("Failed to fetch");
        if (a === "503") return { ok: false, status: 503, json: async () => { throw new Error("busy"); } };
        if (a === "bad") return { ok: true, status: 200, json: async () => JSON.parse("{\"he") };
        return { ok: true, status: 200, json: async () => a };
      };
      return { get, asked };
    };
    let s = server([{ hello: "Hello" }]);
    eq(JSON.stringify(await ctx.getJson(s.get, "/api/strings")) + "|" + s.asked.length + "|" + waits.length,
      '{"hello":"Hello"}|1|0', "answered at once: no retry");
    s = server(["fail", "503", "bad", { hz: 99500000 }]);
    eq(JSON.stringify(await ctx.getJson(s.get, "/api/state")) + "|" + s.asked.join() + "|" + waits.join(),
      '{"hz":99500000}|/api/state,/api/state,/api/state,/api/state|1000,1000,1000',
      "no answer, 503 and a cut body each tried again after 1 s");
    waits.length = 0;
    s = server(Array(10).fill("fail").concat([{ ok: 1 }]));
    eq(JSON.stringify(await ctx.getJson(s.get, "/api/strings")) + "|" + s.asked.length + "|" + waits.length,
      '{"ok":1}|11|10', "the tenth retry answered");
    waits.length = 0;
    s = server(Array(20).fill("503"));
    let err = null;
    try { await ctx.getJson(s.get, "/api/strings"); } catch (e) { err = e.message; }
    eq(err + "|" + s.asked.length + "|" + waits.length, "/api/strings: 503|11|10", "given up after 10 retries");
    ctx.setTimeout = saved;
  }
  let r = await flow({ entries: 8780, sha256: tableSha });
  eq(r.result + "|" + r.log.join("|") + "|" + r.posts.length, "uptodate|Up to date|0", "up to date: nothing fetched or posted");
  r = await flow({ entries: 0 });
  eq(r.result, "updated", "an update");
  eq(JSON.stringify(r.posts), JSON.stringify([[tableBytes.length, tableSha]]), "the table posted with its SHA-256");
  eq(r.log.some(s => s.startsWith("Downloading ")), true, "download progress shown");
  eq(r.log[r.log.length - 1], "Guide updated", "result shown");
  r = await flow({ entries: 0 }, { stream: false });
  eq(r.result, "updated", "an update without a body stream");
  const damaged = tableBytes.slice();
  damaged[100] ^= 1;
  r = await flow({ entries: 0 }, { bytes: damaged });
  eq(r.result + "|" + r.posts.length + "|" + r.log[r.log.length - 1], "mismatch|0|The download does not match its manifest.",
    "a hash mismatch: nothing posted");
  r = await flow({ entries: 0 }, { bytes: tableBytes.slice(0, 1000) });
  eq(r.result + "|" + r.posts.length, "mismatch|0", "a length mismatch: nothing posted");
  r = await flow({ entries: 0 }, { offline: true });
  eq(r.result + "|" + r.log.join("|"), "offline|No internet connection. Use From file.", "no internet: points to From file");
  r = await flow({ entries: 0 }, { m: { ...manifest, format: 2 } });
  eq(r.result + "|" + r.posts.length, "failed|0", "a manifest of another format");
  r = await flow({ entries: 0 }, {}, false);
  eq(r.result + "|" + r.log[r.log.length - 1], "failed|Failed: CRC does not match", "the radio refuses the table");
  // From file: the bytes posted without a SHA-256.
  const log = [], posts = [];
  const io = { status: s => log.push(s), post: async (b, sha) => { posts.push([b.length, sha]); return { ok: true, text: "" }; } };
  eq(await ctx.sendGuide(tableBytes, null, io, t), "updated", "From file");
  eq(JSON.stringify(posts), JSON.stringify([[tableBytes.length, null]]), "From file posts the file as it is");
  // The Firmware card: the line before a check, after one of each result, and after a guide download.
  const note = "The radio restarts to check for a newer version and installs it without asking.";
  eq(ctx.firmwareText({ version: "2026.46.0", slot: "ota_0" }, t), note, "no check since power-up");
  eq(ctx.firmwareText(null, t), note, "no answer from GET /api/firmware");
  const last = (result, kind = "firmware") => ({ version: "2026.47.0", slot: "ota_1",
    last_update: { kind, result, step: "check", lowest_heap: 16384 } });
  eq(ctx.firmwareText(last("up to date"), t), note + " Last check: Up to date (2026.47.0).", "up to date");
  eq(ctx.firmwareText(last("updated"), t), note + " Last check: Firmware updated (2026.47.0).", "updated");
  eq(ctx.firmwareText(last("check failed"), t), note + " Last check: Image check failed (2026.47.0).", "check failed");
  eq(ctx.firmwareText(last("cancelled"), t), note + " Last check: Update cancelled (2026.47.0).", "cancelled");
  eq(ctx.firmwareText(last("updated", "guide"), t), note, "a guide download is not a firmware check");
  const answer = status => async () => ({ status });
  eq(await ctx.checkFirmware(answer(202), t), "The radio is checking for an update. This page reconnects when it is back.",
    "202: the radio restarts");
  eq(await ctx.checkFirmware(answer(409), t), "No network", "409: no network configured");
  eq(await ctx.checkFirmware(answer(500), t), "Failed", "another status");
  eq(await ctx.checkFirmware(async () => { throw new TypeError("Failed to fetch"); }, t), "No connection", "no connection");
  // The Scan card: Scan band and Scan all post /api/scan; the button of the running scan deletes it. A refusal is
  // shown, an accepted request clears it.
  const sent = [], msgs = [];
  let status = 200, current = null;
  const buttons = { band: {}, all: {} };
  let error;
  ctx.bindScan(buttons, async (method, body) => { sent.push(method + " " + JSON.stringify(body)); return { status, error }; },
    s => msgs.push(s), t, () => current);
  await buttons.band.onclick();
  await buttons.all.onclick();
  current = { scope: "all", running: true };
  await buttons.all.onclick();
  current = { scope: "band", running: true };
  await buttons.band.onclick();
  current = { scope: "band", running: false };
  await buttons.band.onclick();
  eq(sent.join("|"), 'POST {"scope":"band"}|POST {"scope":"all"}|DELETE undefined|DELETE undefined|POST {"scope":"band"}',
    "Scan band and Scan all start, the running scan's button cancels it, a stopped scan's starts again");
  // A refusal shows the radio's reason: translated when the page has a string for it, else the radio's text.
  msgs.length = 0;
  for ([status, error] of [[409, "scan running"], [409, "raw mode"], [409, "not in AM, LSB or USB"], [409, "not in a band"],
    [400, "no guide"], [409, "chip busy"], [500, undefined], [0, undefined], [200, undefined]])
    await buttons.all.onclick();
  eq(JSON.stringify(msgs), JSON.stringify(["A scan is running", "Raw mode is on", "Only in AM, LSB and USB",
    "Not in a band", "No guide", "chip busy", "Failed", "Failed", ""]),
    "each refusal's reason, the radio's text for another, Failed without one, cleared when accepted");
  // The buttons: Cancel on the running scan's, the other disabled; both back once it stops, however it stopped.
  const shown = b => `${b.textContent}${b.disabled ? " (disabled)" : ""}${b.hidden ? " (hidden)" : ""}`;
  const show = (s, what, want) => {
    const el = { band: {}, all: {} };
    ctx.showScan(el, s, t);
    eq(`${shown(el.band)}|${shown(el.all)}`, want, what);
  };
  const inBand = { bands: ["MW", "49m"], band: "49m" };
  show({ ...inBand, scan: null }, "no scan since power-up", "Scan band|Scan all");
  show({ ...inBand, scan: { scope: "band", running: true } }, "Scan band runs", "Cancel|Scan all (disabled)");
  show({ ...inBand, scan: { scope: "all", running: true } }, "Scan all runs", "Scan band (disabled)|Cancel");
  show({ ...inBand, scan: { scope: "all", running: false } }, "stopped", "Scan band|Scan all");
  show({ bands: ["MW", "49m"], band: "", scan: { scope: "all", running: true } }, "Scan all runs outside a band",
    "Scan band (disabled) (hidden)|Cancel");
  // The frequency display: the frequency being measured while a scan runs, the tuned one before its first and after.
  const tunedAt = { freq: "6000", unit: "kHz" };
  eq(ctx.freqShown({ ...tunedAt, scan: null }).join(" "), "6000 kHz", "no scan");
  eq(ctx.freqShown({ ...tunedAt, scan: { running: true, khz: null } }).join(" "), "6000 kHz", "before the first");
  eq(ctx.freqShown({ ...tunedAt, scan: { running: true, khz: 5915 } }).join(" "), "5915 kHz", "measuring 5915 kHz");
  eq(ctx.freqShown({ freq: "7100.0", unit: "kHz", scan: { running: true, khz: 7085 } }).join(" "), "7085 kHz",
    "measuring in SSB");
  eq(ctx.freqShown({ ...tunedAt, scan: { running: false, khz: null } }).join(" "), "6000 kHz", "stopped");
  // The line: progress while a scan runs, the last scan after it, Nothing heard without results.
  const results = [{ khz: 6070, rssi: 48, snr: 21, name: "Channel 292" },
    { khz: 5895, rssi: 41, snr: 17, name: "<b>Radio</b> & Co" }];
  eq(ctx.scanText(null, t), "", "no scan since power-up");
  eq(ctx.scanText({ scope: "band", band: "49m", running: true, done: 23, total: 58, results }, t), "Scanning 49m 23/58",
    "progress of Scan band");
  eq(ctx.scanText({ scope: "all", band: null, running: true, done: 0, total: 0, results: [] }, t), "Scanning all 0/0",
    "Scan all while it counts");
  eq(ctx.scanText({ scope: "band", band: "49m", running: false, done: 58, total: 58, results }, t), "Last scan: 49m 58/58",
    "the last scan");
  eq(ctx.scanText({ scope: "all", band: null, running: false, done: 12, total: 990, results: [] }, t),
    "Last scan: all 12/990 · Nothing heard", "stopped early with nothing heard");
  // The table: frequency, name, RSSI, SNR as text; the tuned row marked; a press tunes to the row's frequency.
  const rows = node("tbody");
  rows.children.push("a stale row");
  const tuned = [];
  ctx.renderScan(rows, ctx.scanRows({ running: false, results }, null), 6070000, doc, hz => tuned.push(hz));
  eq(rows.children.length, 2, "two result rows");
  eq(rows.children.map(r => r.className).join("|"), "on|", "the tuned frequency's row marked");
  eq(rows.children[1].children.map(c => c.textContent).join("|"), "5895|<b>Radio</b> & Co|41 dBµV|17 dB",
    "cells as text, unescaped and not parsed");
  rows.children[1].onclick();
  eq(JSON.stringify(tuned), "[5895000]", "a row press tunes to its frequency");
  eq(rows.className, "", "rows of the last scan not stale");
  ctx.renderScan(rows, ctx.scanRows(null, null), 6070000, doc, () => {});
  eq(rows.children.length, 0, "no rows without a scan");
  // A new scan keeps the last scan's rows, dimmed and not selectable, until its first result.
  const lastRows = ctx.scanRows({ running: false, results }, null);
  const started = ctx.scanRows({ running: true, results: [] }, lastRows);
  eq(started.stale, true, "a new scan without a result: the last rows stale");
  eq(started.results, results, "the last scan's rows kept");
  eq(ctx.scanRows({ running: true, results: [] }, started).results, results, "still kept on the next event");
  tuned.length = 0;
  ctx.renderScan(rows, started, 6070000, doc, hz => tuned.push(hz));
  eq(rows.className, "stale", "the table dimmed");
  eq(rows.children.map(r => r.className).join("|"), "|", "no row marked while stale");
  eq(rows.children.every(r => !r.onclick), true, "stale rows not selectable");
  const first = [{ khz: 9420, rssi: 30, snr: 9, name: "First" }];
  const fresh = ctx.scanRows({ running: true, results: first }, started);
  eq(fresh.stale, false, "the new scan's first result replaces them");
  eq(fresh.results, first, "only the new results");
  ctx.renderScan(rows, fresh, 6070000, doc, hz => tuned.push(hz));
  eq(rows.className, "", "no longer dimmed");
  rows.children[0].onclick();
  eq(JSON.stringify(tuned), "[9420000]", "a new row tunes");
  eq(ctx.scanRows({ running: false, results: [] }, started).results.length, 0,
    "a new scan that ends with nothing heard empties the table");
  eq(ctx.scanRows({ running: true, results: [] }, null).results.length, 0, "a scan running at the page's load: no rows");
  // The sender: one request at a time; lines given while it is out go together in the next, at most 64 a request.
  {
    const sent = [], answers = [], done = [];
    const send = ctx.inputSender(script => { sent.push(script); return new Promise(r => answers.push(r)); },
      ok => done.push(ok));
    const tick = () => new Promise(r => setImmediate(r));
    send("turn 1");
    send("turn 1");
    send("press");
    for (let i = 0; i < 70; i++) send(i % 2 ? "side" : "press");
    await tick();
    eq(sent.length, 1, "one request out");
    eq(sent[0], "turn 1", "first request");
    answers[0](true);
    await tick();
    eq(sent.length, 2, "next request after the answer");
    eq(sent[1].split("\n").length, 64, "at most 64 lines a request");
    eq(sent[1].split("\n").slice(0, 3).join("|"), "turn 1|press|press", "waiting lines in order");
    answers[1](false);
    await tick();
    eq(sent[2].split("\n").length, 8, "the other 8 in a third request");
    answers[2](true);
    await tick();
    eq(sent.length, 3, "nothing more to send");
    eq(done.join(" "), "true false true", "done after each request");
  }
  console.log(`page: ${checks} checks, 0 failures`);
})().catch(e => { console.error(e); process.exit(1); });
