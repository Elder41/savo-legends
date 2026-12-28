// Pixel Arena prizes: the server replays every fight, one prize per rival per day, test mode, no uploads.
//   node --test worker/tests/pixel-arena.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";
const MIGRATION_0007 = (await import("node:fs")).readFileSync(path.join(here, "..", "migrations", "0007_risk_events.sql"), "utf8");
const FEE = "klv1ltm53p8dx0v0wa9akl6xtfzl2l65j50lzx4aram4yvcnsc7nz4ks5etfxr";
const MAIN = "klv1mainmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmmm";
const alt = (i) => "klv1alt" + String(i).padStart(55, "a");

function makeDb({ riskTable = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  if (riskTable) sqlite.exec(MIGRATION_0007);
  sqlite.exec(`CREATE TABLE player_progress (wallet_address TEXT PRIMARY KEY, progress_json TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  const tick = () => new Promise(r => setImmediate(r));
  const stmt = (sql) => {
    let params = [];
    const st = {
      sql, get params() { return params; },
      bind(...a) { params = a; return st; },
      async first() { await tick(); return sqlite.prepare(sql).get(...params) ?? null; },
      async all() { await tick(); return { results: sqlite.prepare(sql).all(...params) }; },
      async run() { await tick(); const i = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; }
    };
    return st;
  };
  return {
    sqlite,
    prepare: stmt,
    // Like D1: all statements in one transaction; any error rolls everything back.
    async batch(statements) {
      await tick();
      sqlite.exec("BEGIN");
      try {
        const out = statements.map(s => { const i = sqlite.prepare(s.sql).run(...s.params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; });
        sqlite.exec("COMMIT");
        return out;
      } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
    }
  };
}

// ---- helpers ----
function P({ miners = {}, chests = {}, days = 0, actions = 0, locked } = {}) {
  const p = { level: 1, xp: 0, wins: 0, crystals: miners.crystal || 0, potions: 0, materials: 0, shards: 0, relics: 0,
    chests: { common: 0, rare: 0, epic: 0, legendary: 0, ...chests },
    heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 },
    miners: { stone: 0, copper: 0, iron: 0, crystal: 0, pickaxe: 1, pickaxeCount: 0, ...miners },
    miningStats: { actions, total: 0, days }, battleStartedAt: 0, marketOffers: [] };
  if (locked) p.locked = locked;
  return p;
}
const STARTER = { miners: { stone: 300, copper: 200, iron: 100, crystal: 100 }, chests: { common: 5, rare: 5 } };
function seed(db, wallet, opts) {
  db.sqlite.prepare("INSERT INTO player_progress (wallet_address, progress_json, version) VALUES (?, ?, 1)").run(wallet, JSON.stringify(P(opts)));
}
const prog = (db, w) => JSON.parse(db.sqlite.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json);
const ver = (db, w) => db.sqlite.prepare("SELECT version FROM player_progress WHERE wallet_address = ?").get(w).version;
const risks = (db, kind) => db.sqlite.prepare("SELECT * FROM risk_events WHERE kind = ? ORDER BY id").all(kind);
const b64url = b => Buffer.from(b).toString("base64url");
async function token(wallet) {
  const e = new TextEncoder(), n = Math.floor(Date.now() / 1000);
  const h = b64url(e.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64url(e.encode(JSON.stringify({ iss: "savo-legends", aud: "savo-legends-player", sub: wallet, iat: n, exp: n + 3600 })));
  const k = await crypto.subtle.importKey("raw", e.encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return h + "." + p + "." + b64url(new Uint8Array(await crypto.subtle.sign("HMAC", k, e.encode(h + "." + p))));
}
let clock = 0;
const realNow = Date.now;
Date.now = () => realNow() + clock;
// Daily counters follow UTC days: start a test at 12:00 UTC so it never crosses midnight by accident.
function atNoonUtc() { const d = new Date(realNow()); clock = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 12) - realNow(); }
let ip = 0;
async function call(db, wallet, method, pathname, body, extraEnv = {}, fixedIp) {
  const headers = { "Content-Type": "application/json", "CF-Connecting-IP": fixedIp || ("10.7." + (++ip % 250) + "." + ((ip >> 8) % 250)) };
  if (wallet) headers.Authorization = "Bearer " + await token(wallet);
  const env = { DB: db, PLAYER_SESSION_SECRET: SECRET, KLV_FEE_WALLET: FEE, KLV_MIN_PRICE_UNITS: "10000000", ...extraEnv };
  const r = await worker.fetch(new Request("https://w.test" + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: r.status, data: await r.json() };
}

// ---- tests ----
const TEST = "klv1egf0ls9utkgxxn2avnuvq5nzau5jzdd483340eaq3zkjgxvdjrvqxvc4zg";
const OPEN = { ARENA_REWARDS_ENABLED: "true" };
const TEXT = (await import("node:fs")).readFileSync(WORKER_PATH, "utf8");
const block = TEXT.slice(TEXT.indexOf("// Pixel Arena rules."), TEXT.indexOf("// End of the shared Pixel Arena rules."));
const { arenaFight, ARENA_HEROES, arenaStage } = new Function(block + "; return { arenaFight, ARENA_HEROES, arenaStage };")();
// Plays like a careful player: defend when the rival charges, special when ready.
function play(hero, rival, seed) {
  const f = arenaFight(hero, rival, seed); let moves = "";
  while (!f.over) { const m = f.charge ? "d" : f.fire === 3 ? "k" : "a"; f.step(m); moves += m; }
  return { moves, over: f.over };
}
const start = (db, w, hero, rival, env = OPEN) => call(db, w, "POST", "/api/player/arena/start", { hero, rival }, env);
const finish = (db, w, moves, env = OPEN) => call(db, w, "POST", "/api/player/arena/finish", { moves }, env);
async function win(db, w, hero, rival, env = OPEN) {
  for (;;) {
    const s = await start(db, w, hero, rival, env); assert.equal(s.status, 200, JSON.stringify(s.data));
    const g = play(hero, rival, s.data.result.seed); if (g.over !== "win") continue;
    clock += g.moves.length * 2500;
    return finish(db, w, g.moves, env);
  }
}
test("beating the three rivals gives each prize once per day", async () => {
  atNoonUtc(); const db = makeDb(); seed(db, MAIN, { miners: { crystal: 10 } });
  const want = [[20, 3, 0], [30, 5, 0], [50, 10, 1]];
  for (let r = 0; r < 3; r++) {
    const f = await win(db, MAIN, "Zarion", r); assert.equal(f.status, 200);
    assert.deepEqual(f.data.result.prize, { xp: want[r][0], crystals: want[r][1], commonChests: want[r][2] });
  }
  let p = prog(db, MAIN);
  assert.equal(p.level, 2); assert.equal(p.xp, 0); assert.equal(p.miners.crystal, 28); assert.equal(p.crystals, 28); assert.equal(p.chests.common, 1);
  const again = await win(db, MAIN, "Terrak", 0); assert.equal(again.data.result.prize, null); assert.equal(again.data.result.alreadyToday, true);
  assert.equal(prog(db, MAIN).miners.crystal, 28);
  clock += 24 * 3600 * 1000;
  assert.equal((await win(db, MAIN, "Terrak", 0)).data.result.prize.xp, 20);
  assert.equal(prog(db, MAIN).miners.crystal, 31);
});
test("every hero can win every rival and the replay agrees", async () => {
  atNoonUtc();
  for (const hero of Object.keys(ARENA_HEROES)) {
    const db = makeDb(); seed(db, MAIN, {});
    for (let r = 0; r < 3; r++) assert.equal((await win(db, MAIN, hero, r)).data.result.win, true, hero + r);
  }
});
test("cheating gives nothing", async () => {
  atNoonUtc(); const db = makeDb(); seed(db, MAIN, {});
  assert.equal((await finish(db, MAIN, "aaaa")).status, 409);                       // no fight
  assert.equal((await start(db, MAIN, "Zarion", 2)).status, 409);                   // skipping rivals
  assert.equal((await start(db, MAIN, "__proto__", 0)).status, 400);
  assert.equal((await start(db, MAIN, "Zarion", 0.5)).status, 400);
  const s = await start(db, MAIN, "Zarion", 0);
  const g = play("Zarion", 0, s.data.result.seed);
  assert.equal((await finish(db, MAIN, g.moves)).status, 409);                      // too fast
  clock += 60000;
  for (const bad of ["k", "a", "x", "", "a".repeat(201), g.moves + "a", g.moves.slice(0, -1)]) assert.notEqual((await finish(db, MAIN, bad)).status, 200, bad);
  assert.equal((await call(db, MAIN, "POST", "/api/player/arena/finish", { win: true, prize: { xp: 9999 } }, OPEN)).status, 400);
  assert.equal(prog(db, MAIN).xp, 0);
  assert.equal((await finish(db, MAIN, g.moves)).status, g.over === "win" ? 200 : 409);
  assert.notEqual((await finish(db, MAIN, g.moves)).status, 200);                   // replaying the same win
  clock += 1000; await start(db, MAIN, "Zarion", 0); clock += 61 * 60 * 1000;
  assert.equal((await finish(db, MAIN, "a")).status, 409);                          // expired
});
test("two finish requests at the same time pay once", async () => {
  atNoonUtc(); const db = makeDb(); seed(db, MAIN, {}); let g;
  do { const s = await start(db, MAIN, "Zarion", 0); g = play("Zarion", 0, s.data.result.seed); } while (g.over !== "win");
  clock += 60000;
  const out = await Promise.all([1, 2, 3, 4].map(() => finish(db, MAIN, g.moves)));
  assert.equal(out.filter(o => o.status === 200).length, 1); assert.equal(prog(db, MAIN).xp, 20); assert.equal(prog(db, MAIN).miners.crystal, 3);
});
test("a progress upload cannot reset or forge arena state", async () => {
  atNoonUtc(); const db = makeDb(); seed(db, MAIN, {}); await win(db, MAIN, "Zarion", 0);
  const before = prog(db, MAIN);
  const r = await call(db, MAIN, "PUT", "/api/player/progress", { baseVersion: ver(db, MAIN), progress: { ...before, arena: { day: "", done: 0, run: 3, fight: { hero: "Zarion", rival: 2, seed: 1, startedAt: 1 } } } }, OPEN);
  assert.equal(r.status, 200); assert.deepEqual(prog(db, MAIN).arena, before.arena);
  const old = { ...before }; delete old.arena;                                       // a page that does not know the arena
  await call(db, MAIN, "PUT", "/api/player/progress", { baseVersion: ver(db, MAIN), progress: old }, OPEN);
  assert.deepEqual(prog(db, MAIN).arena, before.arena);
});
test("test mode: only the test wallet, and closed without settings", async () => {
  atNoonUtc(); const db = makeDb(); seed(db, MAIN, {}); seed(db, TEST, {});
  const env = { ARENA_TEST_WALLETS: TEST };
  assert.equal((await start(db, MAIN, "Zarion", 0, env)).status, 403);
  assert.equal((await start(db, TEST, "Zarion", 0, {})).status, 403);
  assert.equal((await win(db, TEST, "Zarion", 0, env)).data.result.prize.xp, 20);
  assert.equal((await start(db, null, "Zarion", 0, OPEN)).status, 401);
  assert.equal((await call(db, null, "GET", "/api/arena/status", undefined, env)).data.open, false);
  assert.equal((await call(db, null, "GET", "/api/arena/status", undefined, OPEN)).data.open, true);
});
test("hero training: the saved level counts, only when open, and never from the page", async () => {
  atNoonUtc(); const db = makeDb(); const levels = { Zarion: 7, Terrak: 10 };
  for (const w of [MAIN, TEST]) {
    seed(db, w, {});
    db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify({ ...prog(db, w), heroLevels: { ...prog(db, w).heroLevels, ...levels } }), w);
  }
  const T = { ...OPEN, ARENA_TRAINING_ENABLED: "true" }, only = { ...OPEN, ARENA_TEST_WALLETS: TEST };
  const go = (w, hero, extra, env) => call(db, w, "POST", "/api/player/arena/start", { hero, rival: 0, ...extra }, env);
  assert.equal((await go(MAIN, "Zarion", { training: true }, T)).data.result.training, 7);
  assert.equal((await go(MAIN, "Aquaria", { training: true }, T)).data.result.training, 1);
  assert.equal((await go(MAIN, "Zarion", {}, T)).data.result.training, 1);                       // older page
  assert.equal((await go(MAIN, "Zarion", { training: 10 }, T)).data.result.training, 1);         // the page cannot choose
  assert.equal((await go(MAIN, "Zarion", { training: true }, only)).data.result.training, 1);    // not open yet
  assert.equal((await go(TEST, "Zarion", { training: true }, only)).data.result.training, 7);    // test wallet
  const s = await go(MAIN, "Terrak", { training: true }, T), f = arenaFight("Terrak", 0, s.data.result.seed, 10); let moves = "";
  while (!f.over) { const m = f.charge ? "d" : f.fire === 3 ? "k" : "a"; f.step(m); moves += m; }
  clock += 60000; const done = await finish(db, MAIN, moves, T);
  assert.equal(f.over, "win"); assert.equal(done.status, 200); assert.equal(done.data.result.prize.xp, 20);
});
test("training level 1 plays exactly like the arena without training", () => {
  for (const hero of Object.keys(ARENA_HEROES)) for (let r = 0; r < 3; r++) {
    const a = play(hero, r, 12345 + r), b = arenaFight(hero, r, 12345 + r, 1); for (const m of a.moves) b.step(m); assert.equal(b.over, a.over);
  }
});
test("Sylvara and Pyrax: gated, in order, one prize each per day", async () => {
  atNoonUtc(); const db = makeDb(); const best = { Terrak: 10 };
  for (const w of [MAIN, TEST]) { seed(db, w, {}); db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify({ ...prog(db, w), heroLevels: { ...prog(db, w).heroLevels, ...best } }), w); }
  const base = { ...OPEN, ARENA_TRAINING_ENABLED: "true", ARENA_TEST_WALLETS: TEST };
  const beat = async (w, r, env) => { for (;;) {
    const s = await call(db, w, "POST", "/api/player/arena/start", { hero: "Terrak", rival: r, training: true }, env); if (s.status !== 200) return s;
    const f = arenaFight("Terrak", r, s.data.result.seed, s.data.result.training); let m = "";
    while (!f.over) { const x = f.charge || (f.venom >= 3 && f.fire < 3) ? "d" : f.fire === 3 ? "k" : "a"; f.step(x); m += x; }
    if (f.over !== "win") continue; clock += m.length * 2500; return finish(db, w, m, env);
  } };
  assert.equal((await call(db, TEST, "POST", "/api/player/arena/start", { hero: "Terrak", rival: 4 }, base)).status, 409);  // in order
  for (let r = 0; r < 3; r++) assert.equal((await beat(MAIN, r, base)).status, 200);
  assert.equal((await beat(MAIN, 3, base)).status, 403);                                                                 // not open yet
  const got = []; for (let r = 0; r < 5; r++) got.push((await beat(TEST, r, base)).data.result.prize);
  assert.deepEqual(got.slice(3), [{ xp: 60, crystals: 12, commonChests: 1 }, { xp: 80, crystals: 15, commonChests: 1 }]);
  assert.equal(prog(db, TEST).miners.crystal, 45); assert.equal(prog(db, TEST).arena.done, 31);
  for (let r = 0; r < 5; r++) assert.equal((await beat(TEST, r, base)).data.result.prize, null);
  const open = { ...base, ARENA_NEW_RIVALS_ENABLED: "true" };
  assert.equal((await call(db, null, "GET", "/api/arena/status", undefined, base)).data.rivals, 3);
  assert.equal((await call(db, null, "GET", "/api/arena/status", undefined, open)).data.prizes.length, 5);
  assert.equal((await start(db, MAIN, "Terrak", 3, open)).status, 200);
});
test("venom: builds with open hits and Defend cleans it", () => {
  const f = arenaFight("Terrak", 3, 7, 10); f.step("a"); assert.equal(f.venom, 1); const ev = f.step("a"); assert.ok(ev.venom > 0); assert.equal(f.venom, 2);
  const d = f.step("d"); assert.equal(d.venom, 0); assert.equal(f.venom, 0);
});
test("weekly ranking: points only from replayed first wins, gated, weekly reset, nothing uploaded", async () => {
  atNoonUtc(); const db = makeDb(); for (const w of [MAIN, TEST]) seed(db, w, {});
  const env = { ...OPEN, ARENA_TEST_WALLETS: TEST }, open = { ...env, ARENA_RANKING_ENABLED: "true" };
  const win = async (w, r, e) => { for (;;) {
    const s = await start(db, w, "Terrak", r, e); assert.equal(s.status, 200); const f = arenaFight("Terrak", r, s.data.result.seed, s.data.result.training); let m = "";
    while (!f.over) { const x = f.charge ? "d" : f.fire === 3 ? "k" : "a"; f.step(x); m += x; }
    if (f.over !== "win") continue; clock += m.length * 2500; const x = await finish(db, w, m, e); assert.equal(x.status, 200); return { r: x.data.result, p: 100 * (r + 1) + Math.max(1, Math.round(100 * f.p / f.max)) };
  } };
  const rank = (w, e) => call(db, w, "GET", "/api/rankings/arena", undefined, e);
  const a = await win(MAIN, 0, env); assert.equal(a.r.points, undefined);                 // closed: counted but not shown
  assert.equal(prog(db, MAIN).arena.points, a.p); assert.deepEqual((await rank(MAIN, env)).data, { ok: true, open: false });
  const b = await win(TEST, 0, env), c = await win(TEST, 1, env); assert.equal(b.r.points, b.p); assert.equal(c.r.weekPoints, b.p + c.p);
  await win(TEST, 0, env); assert.equal(prog(db, TEST).arena.points, b.p + c.p);           // a repeated win adds nothing
  let d = (await rank(MAIN, open)).data; assert.deepEqual(d.top.map(x => [x.rank, x.mine, x.points]), [[1, false, b.p + c.p], [2, true, a.p]]);
  assert.equal(d.me.rank, 2); assert.ok(!JSON.stringify(d).includes(MAIN)); assert.ok(d.endsAt > Date.now());
  assert.equal((await rank(null, open)).data.me, undefined);
  const up = prog(db, MAIN); up.arena.points = 9999; up.arena.week = d.week;               // uploading points does nothing
  await call(db, MAIN, "POST", "/api/player/progress", { baseVersion: ver(db, MAIN), progress: up }, open); assert.equal(prog(db, MAIN).arena.points, a.p);
  clock += 7 * 86400000; d = (await rank(MAIN, open)).data; assert.equal(d.top.length, 0); assert.equal(d.me.rank, null);
  const n = await win(MAIN, 0, open); assert.equal(n.r.weekPoints, n.p);
});
test("KLV Cup: level 1, as many runs as wanted and the best of the day counts, hidden seed, retries never play twice, table and owner review", async () => {
  atNoonUtc(); { const d = new Date(Date.now()); clock += ((8 - d.getUTCDay()) % 7) * 86400000; }   // a Monday, 12:00 UTC
  const P5 = alt(5), HP = { Zarion: 180, Aquaria: 170, Terrak: 240, Zephir: 155, Solarius: 150, Noctaris: 145 }, heroes = Object.keys(HP), today = () => heroes[Math.floor(Date.now() / 86400000) % 6];
  const db = makeDb(); for (const w of [MAIN, TEST, P5]) { seed(db, w, {}); db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify({ ...prog(db, w), level: 5, heroLevels: { ...prog(db, w).heroLevels, [today()]: 10 } }), w); }
  const base = { ...OPEN, ARENA_TRAINING_ENABLED: "true", ARENA_TEST_WALLETS: TEST }, open = { ...base, ARENA_CUP_ENABLED: "true" };
  const A = (w, a, b, e = open) => call(db, w, "POST", "/api/player/arena/cup-" + a, b, e), table = (w, e = open) => call(db, w, "GET", "/api/rankings/cup", undefined, e);
  assert.equal((await A(MAIN, "start", { hero: "Terrak" }, base)).status, 403); assert.deepEqual((await table(MAIN, base)).data, { ok: true, open: false });
  assert.equal((await A(MAIN, "move", { move: "a", turn: 0 })).status, 409);
  const play = async (w, stop = 5) => { let total = 0; for (let r = 0; r < stop; r++) {
    let x = await A(w, "start", { hero: "Terrak" }); assert.equal(x.status, 200); let v = x.data.result; assert.equal(v.rival, r); assert.equal(v.hero, today());   // the page cannot pick another hero
    if (r === 0) assert.equal(v.fight.max, HP[today()]);                                                 // trained to Lv 10, still plays at level 1
    assert.ok(!/seed/.test(JSON.stringify(x.data.progress.arena.cup)) && v.seed === undefined);
    while (!v.over) { clock += 2000; const m = v.fight.charge || v.fight.venom >= 3 ? "d" : v.fight.fire === 3 ? "k" : "a"; x = await A(w, "move", { move: m, turn: v.turn }); assert.equal(x.status, 200, JSON.stringify(x.data.error)); v = x.data.result; }
    total += v.gained; assert.equal(v.runPoints, total); if (v.over === "lose") return total;
  } return total; };
  // reload in the middle of a fight continues it, and the same turn sent twice plays once
  let v = (await A(MAIN, "start", { hero: "Terrak" })).data.result; assert.equal((await A(MAIN, "move", { move: "k", turn: 0 })).status, 409);
  const one = (await A(MAIN, "move", { move: "a", turn: 0 })).data.result, two = (await A(MAIN, "move", { move: "a", turn: 0 })).data.result; assert.deepEqual(one, two); assert.equal(two.turn, 1);
  assert.equal((await A(MAIN, "move", { move: "d", turn: 0 })).status, 409); assert.equal((await A(MAIN, "move", { move: "a", turn: 1 })).status, 429);
  v = (await A(MAIN, "start", { hero: "Zarion" })).data.result; assert.equal(v.hero, today()); assert.deepEqual(v.fight, one.fight);
  while (!v.over) { clock += 2000; v = (await A(MAIN, "move", { move: "a", turn: v.turn })).data.result; }  // never defends: loses at some point
  while (v.over === "win") { v = (await A(MAIN, "start", {})).data.result; while (!v.over) { clock += 2000; v = (await A(MAIN, "move", { move: "a", turn: v.turn })).data.result; } }
  assert.equal(v.over, "lose"); const cupOf = w => prog(db, w).arena.cup, runs = [v.runPoints]; assert.equal(cupOf(MAIN).points, v.runPoints);
  for (const n of [2, 3]) {                                                                               // more runs today: only the best one counts
    let q = (await table(MAIN)).data.me.today; assert.deepEqual([q.run, q.over, q.rival], [n, true, 0]);
    v = (await A(MAIN, "start", {})).data.result; assert.deepEqual([v.run, v.rival, v.runPoints, v.turn], [n, 0, 0, 0]);
    do { while (!v.over) { clock += 2000; const m = n === 2 ? (v.fight.charge || v.fight.venom >= 3 ? "d" : v.fight.fire === 3 ? "k" : "a") : "d"; v = (await A(MAIN, "move", { move: m, turn: v.turn })).data.result; }
      if (!v.runOver) v = (await A(MAIN, "start", {})).data.result; } while (!v.runOver);
    runs.push(v.runPoints); assert.equal(v.dayBest, Math.max(...runs)); assert.equal(cupOf(MAIN).points, Math.max(...runs)); assert.equal(cupOf(MAIN).days, 1);
  }
  assert.equal(runs[2], 0); assert.deepEqual([cupOf(MAIN).runs, cupOf(MAIN).dayRuns, cupOf(MAIN).dayHours > 0], [3, 3, true]);
  const first = cupOf(MAIN).points;
  for (let i = 0; i < 5; i++) await (async () => { for (const w of [TEST, P5]) await play(w); clock += 86400000; })();              // five days for TEST (the team) and P5, one for MAIN
  let d = (await table(MAIN)).data; const pts = w => prog(db, w).arena.cup.points, list = [MAIN, TEST, P5].filter(pts).sort((a, b) => pts(b) - pts(a));
  assert.deepEqual(d.top.map(x => [x.points, x.prize]), list.map(w => [pts(w), w === P5 ? 3000 : 0])); assert.deepEqual(d.top.map(x => !!x.team), list.map(w => w === TEST)); assert.equal(d.hero, today()); assert.notEqual(d.tomorrow, d.hero); assert.equal(d.example, true); assert.equal(d.review, undefined);
  assert.ok(!JSON.stringify(d).includes(TEST) && !JSON.stringify(d).includes(MAIN));
  const up = prog(db, MAIN); up.arena.cup.points = 9000; await call(db, MAIN, "POST", "/api/player/progress", { baseVersion: ver(db, MAIN), progress: up }, open); assert.equal(prog(db, MAIN).arena.cup.points, first);
  clock += 7 * 86400000; await play(TEST, 1); d = (await table(TEST, { ...open, ARENA_CUP_POOL: "100,10" })).data;             // next week: last week's list, only for the owner
  assert.equal(d.example, false); assert.equal(d.pool.total, 100); const got = w => d.review.rows.find(x => x.wallet === w); assert.equal(got(P5).prize, 30); assert.equal(got(P5).days, 5); assert.equal(got(TEST).prize, 0); assert.equal(got(TEST).team, true);
  assert.equal((await table(MAIN)).data.review, undefined);
  assert.deepEqual(got(P5).signs, []); assert.ok(got(P5).runs >= 5);                                         // a normal player has no warnings
  { const p = prog(db, P5), k = p.arena.cup.week === d.review.week ? p.arena.cup : p.arena.cup.prev; Object.assign(k, { dayRuns: 400, dayHours: 23, turns: 9000, quick: 8900 }); db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), P5); }
  d = (await table(TEST, { ...open, ARENA_CUP_POOL: "100,10" })).data; assert.equal(got(P5).signs.length, 3); assert.equal(got(P5).prize, 30);   // a robot: warnings for the owner, who decides
});
test("outfits: the dressing room is offered only to test wallets", async () => {
  const db = makeDb(); for (const w of [MAIN, TEST]) seed(db, w, {});
  const env = { ...OPEN, ARENA_TEST_WALLETS: TEST }, ask = w => call(db, w, "GET", "/api/arena/status", undefined, env);
  assert.equal((await ask(TEST)).data.outfits, true); assert.equal((await ask(MAIN)).data.outfits, undefined); assert.equal((await ask(null)).data.outfits, undefined);
});
test("Adventure: gated, in order, replayed by the server, each level pays once", async () => {
  atNoonUtc(); const db = makeDb(); for (const w of [MAIN, TEST]) seed(db, w, {}); { const p = prog(db, TEST); p.heroLevels = { ...p.heroLevels, Zarion: 10 }; db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), TEST); }
  const base = { ...OPEN, ARENA_TRAINING_ENABLED: "true", ARENA_TEST_WALLETS: TEST };
  const go = (a, b, w = TEST, e = base) => call(db, w, "POST", "/api/player/arena/adventure-" + a, b, e), st = w => call(db, w, "GET", "/api/arena/status", undefined, base);
  assert.equal((await go("start", { hero: "Terrak", level: 1 }, MAIN)).status, 403); assert.equal((await st(MAIN)).data.adventure, undefined);
  assert.equal((await go("start", { hero: "Terrak", level: 2 })).status, 409); for (const level of [0, 501, 1.5, "1"]) assert.equal((await go("start", { hero: "Terrak", level })).status, 400);
  assert.equal((await go("finish", { moves: "a" })).status, 409);
  const solve = r => { const g = arenaStage(r.level), f = arenaFight(r.hero, g.rival, r.seed, r.training, g); let m = ""; while (!f.over) { const x = f.charge || (f.venom >= 3 && f.fire < 3) ? "d" : f.fire === 3 ? "k" : "a"; f.step(x); m += x; } return [f.over, m]; };
  const clear = async level => { for (;;) { const s = await go("start", { hero: "Zarion", level }); assert.equal(s.status, 200); const [o, m] = solve(s.data.result); if (o !== "win") continue; clock += 1000; assert.equal((await go("finish", { moves: m })).status, 409); clock += m.length * 2500; const r = await go("finish", { moves: m }); assert.equal(r.status, 200); return r.data.result; } };
  for (let n = 1; n <= 10; n++) assert.deepEqual((await clear(n)).prize, n === 10 ? { xp: 25, crystals: 5, commonChests: 0 } : { xp: 5, crystals: 1, commonChests: 0 });
  assert.equal(prog(db, TEST).miners.crystal, 14); assert.equal((await clear(3)).prize, null); assert.equal((await st(TEST)).data.adventure.cleared, 10);
  const up = prog(db, TEST); up.arena.adventure.cleared = 499; await call(db, TEST, "POST", "/api/player/progress", { baseVersion: ver(db, TEST), progress: up }, base); assert.equal(prog(db, TEST).arena.adventure.cleared, 10);
});
test("KLV Cup prize: base plus a share of last week's delivered shop sales, fixed before the week starts", async () => {
  atNoonUtc(); { const d = new Date(Date.now()); clock += ((10 - d.getUTCDay()) % 7) * 86400000; }   // a Wednesday
  const db = makeDb(); seed(db, TEST, {}); const env = { ...OPEN, ARENA_CUP_ENABLED: "true" }, get = async e => (await call(db, null, "GET", "/api/rankings/cup", undefined, e || env)).data;
  assert.deepEqual((await get()).pool, { total: 10000, base: 10000, percent: 20 });          // no sales yet
  let order = 0;
  const day = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 19).replace("T", " "), add = (klv, status, n) => db.sqlite.prepare("INSERT INTO shop_orders (id, wallet, product, price_units, receiver, created_at, expires_at, status, delivered_at) VALUES (?, 'w', 'p', ?, 'r', 0, 0, ?, ?)").run("o" + ++order, klv * 1e6, status, n === null ? null : day(n));
  add(67000, "delivered", -7); add(9000, "pending", null); add(9000, "delivered", -14); add(5000, "delivered", 0);
  let d = await get(); assert.equal(d.nextTotal, 11000); add(20000, "delivered", 0); d = await get(); assert.equal(d.nextTotal, 15000);   // this week only moves next week assert.equal(d.pool.total, 23400); assert.deepEqual(d.prizes, [7020, 4680, 3270, 2340, 1870, 840, 840, 840, 840, 840]); assert.equal(d.example, true);
  add(433000, "delivered", -5); d = await get({ ...env, ARENA_CUP_POOL: "10000,20" }); assert.equal(d.pool.total, 110000); assert.equal(d.example, false);
  assert.deepEqual(d.prizes, [33000, 22000, 15400, 11000, 8800, 3960, 3960, 3960, 3960, 3960]);
});
test("Adventure open to everyone: any signed-in wallet plays and is paid, visitors see it without prizes", async () => {
  atNoonUtc(); const db = makeDb(); seed(db, MAIN, {}); const env = { ...OPEN, ARENA_TRAINING_ENABLED: "true", ARENA_TEST_WALLETS: TEST, ARENA_ADVENTURE_ENABLED: "true" };
  const st = async w => (await call(db, w, "GET", "/api/arena/status", undefined, env)).data;
  assert.deepEqual((await st(null)).adventure, { cleared: 0 }); assert.equal((await st(MAIN)).outfits, undefined);
  for (;;) {
    const s = await call(db, MAIN, "POST", "/api/player/arena/adventure-start", { hero: "Terrak", level: 1 }, env); assert.equal(s.status, 200);
    const r = s.data.result, g = arenaStage(1), f = arenaFight("Terrak", g.rival, r.seed, r.training, g); let m = ""; while (!f.over) { const x = f.charge ? "d" : f.fire === 3 ? "k" : "a"; f.step(x); m += x; }
    if (f.over !== "win") continue; clock += m.length * 2500; const e = await call(db, MAIN, "POST", "/api/player/arena/adventure-finish", { moves: m }, env); assert.deepEqual(e.data.result.prize, { xp: 5, crystals: 1, commonChests: 0 }); break;
  }
  assert.equal((await st(MAIN)).adventure.cleared, 1);
});

test("Adventure: five more rivals from world 2 on, each with its own rule", () => {
  const at = n => arenaStage(n), names = n => at(n).rival;
  for (let n = 1; n <= 50; n++) assert.ok(names(n) < 5, "world 1 keeps the five arena rivals");
  assert.deepEqual([51, 52, 53, 54, 55].map(names), [5, 6, 7, 8, 9]);
  const count = Array(10).fill(0); for (let n = 51; n <= 500; n++) count[names(n)]++;
  assert.ok(Math.min(...count) >= 40, "all ten show up often: " + count);
  const play = (n, pick) => { const all = []; for (let s = 1; s < 60; s++) { const f = arenaFight("Zarion", names(n), s * 7919, 10, at(n)); while (!f.over) { const before = { ...f }, move = pick(f); all.push({ ev: f.step(move), move, before, after: { ...f } }); } } return all; };
  const hit = f => f.fire === 3 && !f.charge ? "k" : "a";
  for (const { ev, before, after } of play(51, hit)) assert.equal(after.venom, ev.foe === "heavy" && ev.foeDmg ? 3 : before.venom);
  assert.ok(play(52, hit).some(x => x.ev.drain > 0) && play(52, hit).every(x => x.after.e <= at(52).hp));
  const cold = play(53, hit).filter(x => x.ev.foe === "heavy"); assert.ok(cold.length && cold.every(x => x.after.fire === 0 && x.ev.frozen > 0));
  assert.ok(play(54, hit).every(x => x.ev.faded === (x.before.charge && x.move === "a")));
  assert.ok(play(55, hit).filter(x => x.ev.foe).every(x => x.ev.rage === (x.after.e < at(55).hp / 2)));
});

test("Adventure levels give ranking points once each: 20, boss 100, world boss 300", async () => {
  atNoonUtc(); { const d = new Date(Date.now()); clock += ((8 - d.getUTCDay()) % 7) * 86400000; }   // a Monday
  const db = makeDb(), env = { ...OPEN, ARENA_TRAINING_ENABLED: "true", ARENA_ADVENTURE_ENABLED: "true", ARENA_RANKING_ENABLED: "true" }; seed(db, MAIN, {});
  const at = cleared => { const p = prog(db, MAIN); p.heroLevels = { ...p.heroLevels, Zarion: 10 }; p.arena = { ...(p.arena || {}), adventure: { cleared, fight: null } }; db.sqlite.prepare("UPDATE player_progress SET progress_json = ? WHERE wallet_address = ?").run(JSON.stringify(p), MAIN); };
  const clear = async level => { for (;;) {
    const s = await call(db, MAIN, "POST", "/api/player/arena/adventure-start", { hero: "Zarion", level }, env); assert.equal(s.status, 200);
    const r = s.data.result, g = arenaStage(level), f = arenaFight("Zarion", g.rival, r.seed, r.training, g); let m = ""; while (!f.over) { const x = f.charge ? "d" : f.fire === 3 ? "k" : "a"; f.step(x); m += x; }
    if (f.over !== "win") continue; clock += m.length * 2500; const e = await call(db, MAIN, "POST", "/api/player/arena/adventure-finish", { moves: m }, env); assert.equal(e.status, 200); return e.data.result;
  } };
  at(0); assert.equal((await clear(1)).points, 20); const again = await clear(1); assert.equal(again.points, undefined); assert.equal(prog(db, MAIN).arena.points, 20);
  at(9); assert.deepEqual([(await clear(10)).weekPoints, prog(db, MAIN).arena.points], [120, 120]);
  at(49); assert.equal((await clear(50)).points, 300);
  let d = (await call(db, MAIN, "GET", "/api/rankings/arena", undefined, env)).data; assert.equal(d.me.rank, 1); assert.equal(d.top[0].points, 420);
  clock += 7 * 86400000; at(50); assert.equal((await clear(51)).weekPoints, 20);                 // a new week starts from zero
});
test("Prize Supporters: gated, badge and list from delivered orders, one chest per purchase, never twice, never points", async () => {
  atNoonUtc(); clock += Math.max(0, Date.UTC(2027, 0, 6, 12) - Date.now()); { const d = new Date(Date.now()); clock += ((10 - d.getUTCDay()) % 7) * 86400000; }   // a Wednesday after the start
  const P5 = alt(5), P6 = alt(6), db = makeDb(); for (const w of [MAIN, TEST, P5, P6]) seed(db, w, {});
  const cup = { ...OPEN, ARENA_CUP_ENABLED: "true", ARENA_CUP_POOL: "10000,20", ARENA_TEST_WALLETS: TEST }, on = { ...cup, SUPPORTERS_ENABLED: "true" };
  const table = async (w, e = on) => (await call(db, w, "GET", "/api/rankings/cup", undefined, e)).data, take = (w, e = on) => call(db, w, "POST", "/api/player/shop/supporter-chests", {}, e);
  assert.deepEqual((await table(MAIN)).supporters.top, []);
  let k = 0; const at = n => new Date(Date.now() + n * 86400000).toISOString().slice(0, 19).replace("T", " ");
  const buy = (w, klv, status = "delivered", n = 0) => db.sqlite.prepare("INSERT INTO shop_orders (id, wallet, product, price_units, receiver, created_at, expires_at, status, delivered_at) VALUES (?, ?, 'p', ?, 'r', 0, 0, ?, ?)").run("s" + ++k, w, klv * 1e6, status, status === "delivered" ? at(n) : null);
  buy(MAIN, 150); buy(MAIN, 400); buy(MAIN, 125); buy(MAIN, 2500, "pending"); buy(MAIN, 2500, "refund_needed"); buy(TEST, 2500); buy(P5, 1000); buy(P6, 399, "delivered", -7);
  let d = await table(MAIN, cup); assert.equal(d.supporters, undefined); assert.equal(d.me.support, undefined); assert.equal((await take(MAIN, cup)).status, 403);      // closed for everyone but the test wallet
  assert.ok((await table(TEST, cup)).supporters);
  d = await table(MAIN); assert.deepEqual(d.supporters.top.map(x => [x.added, x.team, x.top, x.mine]), [[500, true, false, false], [200, false, true, false], [135, false, false, true]]);
  assert.deepEqual(d.me.support, { added: 135, chests: { common: 1, rare: 1, epic: 0 } }); assert.ok(![MAIN, TEST, P5].some(w => JSON.stringify(d).includes(w)));
  const before = prog(db, MAIN), two = await Promise.all([take(MAIN), take(MAIN)]); assert.equal(two.filter(x => x.status === 200).length, 1);   // at the same time: once
  const p = prog(db, MAIN); assert.equal(p.chests.common, before.chests.common + 1); assert.equal(p.chests.rare, before.chests.rare + 1); assert.equal(p.arena.cup.points, 0);
  assert.equal((await take(MAIN)).status, 409);
  p.arena.supporter = { common: 0, rare: 0, epic: 0 }; await call(db, MAIN, "POST", "/api/player/progress", { baseVersion: ver(db, MAIN), progress: p }, on); assert.equal((await take(MAIN)).status, 409);   // an upload cannot reset it
  buy(MAIN, 1000); assert.deepEqual((await take(MAIN)).data.result.chests, { common: 0, rare: 0, epic: 1 });
  assert.deepEqual((await take(P6)).data.result.chests, { common: 1, rare: 0, epic: 0 });                                                     // last week's chest is not lost
  assert.equal((await take(alt(7))).status, 409); assert.equal((await call(db, null, "POST", "/api/player/shop/supporter-chests", {}, on)).status, 401);
});
