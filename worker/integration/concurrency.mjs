// Concurrency and duplicate-payment checks against the integration environment (server.mjs running).
// Real Worker, separate SQLite D1, real Ed25519 sign-in. Only the Klever chain is a stand-in.
import { DatabaseSync } from "node:sqlite";
const API = "http://127.0.0.1:8787", K = "http://127.0.0.1:8788";
const ORIGIN = "https://phase2-test.savo-legends.pages.dev";
const W = await (await fetch(K + "/wallets")).json();
let ipN = 0;
async function req(method, path, body, token) {
  const headers = { "Content-Type": "application/json", Origin: ORIGIN, "CF-Connecting-IP": "10.9." + (++ipN % 250) + "." + (ipN >> 8) };
  if (token) headers.Authorization = "Bearer " + token;
  const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}
async function signIn(name) {
  const c = await req("POST", "/api/auth/challenge", { walletAddress: W[name] });
  const { signature } = await (await fetch(K + "/sign", { method: "POST", body: JSON.stringify({ name, message: c.data.message }) })).json();
  const v = await req("POST", "/api/auth/verify", { walletAddress: W[name], nonce: c.data.nonce, signature });
  if (!v.data.token) throw new Error("sign-in failed " + JSON.stringify(v.data));
  // first progress upload creates the server row
  const g = await req("GET", "/api/player/progress", undefined, v.data.token);
  if (!g.data.progress) {
    const p = { level: 1, xp: 0, wins: 0, crystals: 0, potions: 0, materials: 0, shards: 0, relics: 0, chests: { common: 0, rare: 0, epic: 0, legendary: 0 },
      heroLevels: { Zarion: 1, Aquaria: 1, Terrak: 1, Zephir: 1, Solarius: 1, Noctaris: 1 }, miners: { stone: 50, copper: 0, iron: 0, crystal: 0, pickaxe: 1 },
      miningStats: { actions: 0, total: 0 }, battleStartedAt: 0, marketOffers: [] };
    await req("PUT", "/api/player/progress", { progress: p, baseVersion: 0 }, v.data.token);
  }
  return v.data.token;
}
async function broadcast(sender, payments, memos) {
  const r = await (await fetch(K + "/broadcast", { method: "POST", body: JSON.stringify({
    sender, contracts: payments.map(p => ({ payload: { receiver: p.receiver, amount: p.units, kda: "KLV" } })),
    data: memos.map(m => Buffer.from(m).toString("base64")) }) })).json();
  return r.data.txsHashes[0];
}
const db = new DatabaseSync(new URL("./test-d1.sqlite", import.meta.url).pathname);
const count = w => JSON.parse(db.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(w).progress_json).miners.pickaxeCount ?? 0;
const results = [];
const ok = (name, cond, extra = "") => { results.push(!!cond); console.log((cond ? "PASS " : "FAIL ") + name + (cond || !extra ? "" : "  [" + extra + "]")); };

const tB = await signIn("B");
const start = count(W.B);

// 1. Two different orders bought at the same time, each confirmed 5 times in parallel.
const o1 = (await req("POST", "/api/player/shop/order", { product: "pickaxes_10" }, tB)).data.result.order;
const o2 = (await req("POST", "/api/player/shop/order", { product: "pickaxes_100" }, tB)).data.result.order;
const h1 = await broadcast(W.B, [o1], [o1.memo]);
const h2 = await broadcast(W.B, [o2], [o2.memo]);
const all = await Promise.all([...Array(5)].flatMap(() => [
  req("POST", "/api/player/shop/confirm", { orderId: o1.id, txHash: h1 }, tB),
  req("POST", "/api/player/shop/confirm", { orderId: o2.id, txHash: h2 }, tB)
]));
ok("10 parallel confirmations of 2 purchases: all answer OK", all.every(r => r.status === 200), JSON.stringify(all.map(r => r.status)));
ok("each purchase delivered exactly once (+110)", count(W.B) === start + 110, String(count(W.B) - start));

// 2. Mining at the same time as a purchase: both kept.
const o3 = (await req("POST", "/api/player/shop/order", { product: "pickaxes_10" }, tB)).data.result.order;
const h3 = await broadcast(W.B, [o3], [o3.memo]);
const before = JSON.parse(db.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(W.B).progress_json).miningStats.actions;
const mix = await Promise.all([
  req("POST", "/api/player/shop/confirm", { orderId: o3.id, txHash: h3 }, tB),
  ...[...Array(4)].map(() => req("POST", "/api/player/mine", {}, tB))
]);
const after = JSON.parse(db.prepare("SELECT progress_json FROM player_progress WHERE wallet_address = ?").get(W.B).progress_json);
ok("purchase + 4 mining actions at once: purchase kept", mix[0].status === 200 && count(W.B) === start + 120);
ok("purchase + 4 mining actions at once: every successful mining action kept",
  after.miningStats.actions - before === mix.slice(1).filter(r => r.status === 200).length, JSON.stringify(mix.map(r => r.status)));

// 3. Duplicate payment: the same hash for another order (even with both memos).
const o4 = (await req("POST", "/api/player/shop/order", { product: "pickaxes_1000" }, tB)).data.result.order;
const dup = await req("POST", "/api/player/shop/confirm", { orderId: o4.id, txHash: h1 }, tB);
ok("an already used hash cannot pay another order", dup.status === 409 && count(W.B) === start + 120, JSON.stringify(dup.data));

// 4. Same hash used at the same time for the shop and the KLV market.
const tA = await signIn("A");
const offer = await req("POST", "/api/player/klv-market/create", { giveItem: "stone", giveAmount: 5, priceKlv: "10" }, tA);
const res = (await req("POST", "/api/player/klv-market/reserve", { offerId: offer.data.result.offerId }, tB)).data.result.reservation;
const shopOrder = (await req("POST", "/api/player/shop/order", { product: "pickaxes_10" }, tB)).data.result.order;
// A transaction can only match one of them; the market one is real, the shop tries to reuse it.
const hm = await broadcast(W.B, res.payments, [res.memo, shopOrder.memo]);
const race = await Promise.all([
  req("POST", "/api/player/klv-market/confirm", { reservationId: res.id, txHash: hm }, tB),
  req("POST", "/api/player/shop/confirm", { orderId: shopOrder.id, txHash: hm }, tB)
]);
ok("market and shop race on one hash: only the market accepts it", race[0].status === 200 && race[1].status === 409, JSON.stringify(race.map(r => [r.status, r.data.error])));
const shopAgain = await req("POST", "/api/player/shop/confirm", { orderId: shopOrder.id, txHash: hm }, tB);
ok("afterwards the shop still refuses it (global registry)", shopAgain.status === 409 && /already used/.test(shopAgain.data.error), JSON.stringify(shopAgain.data));
const reg = db.prepare("SELECT source, COUNT(*) AS n FROM used_payments GROUP BY source").all();
const delivered = db.prepare("SELECT COUNT(*) AS n FROM shop_orders WHERE status = 'delivered'").get().n;
const soldKlv = db.prepare("SELECT COUNT(*) AS n FROM klv_offers WHERE status = 'sold'").get().n;
const bySource = Object.fromEntries(reg.map(r => [r.source, r.n]));
ok("used_payments has exactly one row per delivered purchase", bySource.shop === delivered && bySource["klv-market"] === soldKlv, JSON.stringify({ reg, delivered, soldKlv }));
const dupRows = db.prepare("SELECT tx_hash, COUNT(*) n FROM used_payments GROUP BY tx_hash HAVING n > 1").all();
ok("no hash appears twice in used_payments", dupRows.length === 0);

// 5. Another wallet cannot confirm B's order with B's payment.
const o5 = (await req("POST", "/api/player/shop/order", { product: "pickaxes_10" }, tB)).data.result.order;
const h5 = await broadcast(W.B, [o5], [o5.memo]);
const stolen = await req("POST", "/api/player/shop/confirm", { orderId: o5.id, txHash: h5 }, tA);
ok("another wallet cannot claim this order", stolen.status === 404);

console.log(`${results.filter(Boolean).length}/${results.length} passed`);
process.exit(results.every(Boolean) ? 0 : 1);
