// Feeds real worker.js mining/action answers into the validators copied from index.html.
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [,, workerPath, htmlPath] = process.argv;
const worker = (await import(pathToFileURL(workerPath).href)).default;
const html = readFileSync(htmlPath, "utf8");
const grab = name => { const m = html.match(new RegExp("  function " + name + "\\([^)]*\\) \\{[^\\n]*\\}(?=\\n)|  function " + name + "\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}")); if (!m) throw new Error("missing " + name); return m[0]; };
const src = ["isValidVersion","isProgressObject","isCount","isValidMiners","isValidMiningStats","isValidDrops"].map(grab).join("\n");
const V = new Function('const MINED = ["stone", "copper", "iron", "crystal"];\n' + src + "\nreturn {isValidVersion,isProgressObject,isValidMiners,isValidMiningStats,isValidDrops};")();
const SECRET = "s"; const W = "klv1conformanceaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const sqlite = new DatabaseSync(":memory:");
sqlite.exec("CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP); CREATE TABLE players (id INTEGER PRIMARY KEY AUTOINCREMENT, wallet_address TEXT UNIQUE, username TEXT NOT NULL, level INTEGER DEFAULT 1, experience INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP);");
const DB = { prepare(sql) { let p = []; const st = { bind(...a) { p = a; return st; }, async first() { return sqlite.prepare(sql).get(...p) ?? null; }, async all() { return { results: sqlite.prepare(sql).all(...p) }; }, async run() { const i = sqlite.prepare(sql).run(...p); return { meta: { changes: Number(i.changes) } }; } }; return st; } };
const b64 = b => Buffer.from(b).toString("base64url");
async function tok() { const e = new TextEncoder(), n = Math.floor(Date.now()/1000); const h = b64(e.encode(JSON.stringify({alg:"HS256",typ:"JWT"}))), pl = b64(e.encode(JSON.stringify({iss:"savo-legends",aud:"savo-legends-player",sub:W,iat:n,exp:n+3600}))); const k = await crypto.subtle.importKey("raw", e.encode(SECRET), {name:"HMAC",hash:"SHA-256"}, false, ["sign"]); return h+"."+pl+"."+b64(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h+"."+pl)))); }
async function call(path, body) { const r = await worker.fetch(new Request("https://w.test/api/player/" + path, { method: "POST", headers: { Authorization: "Bearer " + await tok(), "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }), { DB, PLAYER_SESSION_SECRET: SECRET }); return { status: r.status, data: await r.json() }; }
let checked = 0, bad = [];
for (const pickaxe of [1, 2, 3, 4]) {
  sqlite.exec("DELETE FROM player_progress"); try { sqlite.exec("DELETE FROM savo_chat_rate_limits"); } catch {}
  sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(W, JSON.stringify({ level: 3, miners: { stone: 999999999, copper: 5, iron: 0, crystal: 0, pickaxe }, miningStats: { actions: 999999999, total: 999999999 } }));
  for (let i = 0; i < 35; i++) {
    const r = await call("mine");
    if (r.status !== 200) { if (r.status === 429) break; bad.push(["mine status", r.status, r.data]); continue; }
    const d = r.data; checked++;
    const res = { version: V.isValidVersion(d.version), miners: V.isValidMiners(d.miners), stats: V.isValidMiningStats(d.miningStats), drops: V.isValidDrops(d.drops) };
    if (!Object.values(res).every(Boolean)) bad.push(["mine", pickaxe, res, d]);
    const keys = { miners: Object.keys(d.miners).sort().join(), stats: Object.keys(d.miningStats).sort().join(), drops: Object.keys(d.drops).sort().join() };
    if (keys.miners !== "copper,crystal,iron,pickaxe,stone" || keys.stats !== "actions,total" || keys.drops !== "copper,crystal,iron,stone") bad.push(["mine keys", keys]);
  }
}
// Actions: version must be a valid number and progress an object
sqlite.exec("DELETE FROM player_progress"); try { sqlite.exec("DELETE FROM savo_chat_rate_limits"); } catch {}
sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 7)").run(W, JSON.stringify({ level: 3, battleStartedAt: Date.now() - 6000, miners: { stone: 500, copper: 500, iron: 500, crystal: 500, pickaxe: 1 }, chests: { common: 3 } }));
for (const [path, body] of [["battle/win"], ["battle/start"], ["hero/upgrade", { hero: "Zarion" }], ["chest/open", { type: "common" }], ["forge/upgrade"]]) {
  const r = await call(path, body);
  if (r.status !== 200) { console.log("  (skipped " + path + ": " + r.status + " " + (r.data.error || "") + ")"); continue; }
  checked++;
  if (!V.isValidVersion(r.data.version) || !V.isProgressObject(r.data.progress) || !V.isValidMiningStats(r.data.progress.miningStats) || !V.isValidMiners(r.data.progress.miners)) bad.push([path, r.data]);
}
console.log(`worker: ${workerPath}\nchecked ${checked} real answers, mismatches: ${bad.length}`);
if (bad.length) console.log(JSON.stringify(bad.slice(0, 5), null, 1));
process.exit(bad.length ? 1 : 0);
