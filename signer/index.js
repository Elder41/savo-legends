// SAVO Lucky Wheel - reward signer.
//
// A separate Cloudflare Worker that holds the ONLY copy of the private key of the dedicated
// rewards wallet (never the owner's personal wallet). The game Worker never sees the key: it can
// only ask this service, through a private service binding, to pay one prize.
//
// Every limit that protects the funds is enforced HERE, independently of the game Worker:
//   - only the assets in ASSET_RULES (SAVO-3EX7, KLV, allow-listed NFT collections);
//   - a maximum per payout, a daily cap per asset class and a daily cap per recipient;
//   - one payment per payout id, whatever happens (retries, timeouts, crashes);
//   - a pause switch (SIGNER_PAUSED) and an automatic pause on any unexpected answer.
//
// How a payout can never be paid twice:
//   1. A payout id is stored with its first signed transaction BEFORE that transaction is sent.
//   2. A retry never signs a new transaction while the previous one could still execute. It sends
//      the SAME signed bytes again (same hash, same nonce: the blockchain executes a nonce once).
//   3. A new transaction is signed only when the blockchain shows the previous one FAILED.
//   4. If the account nonce moved past the transaction but the transaction is not visible yet,
//      the signer waits (indexer delay) and, after a timeout, sends the payout to manual review.
//   5. Only one transaction is in flight at a time, so nonces never overlap.
// All of this runs inside one Durable Object instance, one request at a time.

const SAVO_ASSET = "SAVO-3EX7";
const TRANSFER_TYPE_URL = "type.googleapis.com/proto.TransferContract";
const HARD_MAX = { savoUnits: 1000 * 1000, klvUnits: 1000 * 1000000 }; // 1,000 SAVO / 1,000 KLV per payout, whatever the config says
const REBROADCAST_AFTER_MS = 20 * 1000;
const REVIEW_AFTER_MS = 60 * 60 * 1000;
const MAX_ATTEMPTS = 3;

// ---- small helpers ----------------------------------------------------------------------------
const enc = new TextEncoder();
function hex(bytes) { return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join(""); }
function fromHex(h) { const out = new Uint8Array(h.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16); return out; }
function b64(bytes) { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); }
function utcDay(ms) { return new Date(ms).toISOString().slice(0, 10); }
function intEnv(env, name, def, max) {
  const raw = env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? Math.min(n, max) : 0; // a bad value disables, never widens
}
function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length || !a.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

// ---- bech32 Klever addresses --------------------------------------------------------------------
const BECH32 = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const v of values) { const top = chk >>> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= G[i]; }
  return chk >>> 0;
}
function hrpExpand(hrp) { const o = []; for (const c of hrp) o.push(c.charCodeAt(0) >> 5); o.push(0); for (const c of hrp) o.push(c.charCodeAt(0) & 31); return o; }
export function decodeAddress(address) {
  if (typeof address !== "string" || address.length !== 62 || address !== address.toLowerCase() || !address.startsWith("klv1")) return null;
  const data = [];
  for (const ch of address.slice(4)) { const v = BECH32.indexOf(ch); if (v === -1) return null; data.push(v); }
  if (polymod([...hrpExpand("klv"), ...data]) !== 1) return null;
  let acc = 0, bits = 0; const out = [];
  for (const w of data.slice(0, -6)) { acc = (acc << 5) | w; bits += 5; while (bits >= 8) { bits -= 8; out.push((acc >> bits) & 255); } acc &= (1 << bits) - 1; }
  if (bits >= 5 || acc !== 0 || out.length !== 32) return null;
  return new Uint8Array(out);
}
export function encodeAddress(pub) {
  const words = []; let acc = 0, bits = 0;
  for (const b of pub) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { bits -= 5; words.push((acc >> bits) & 31); } acc &= (1 << bits) - 1; }
  if (bits) words.push((acc << (5 - bits)) & 31);
  const pm = polymod([...hrpExpand("klv"), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const chk = []; for (let i = 0; i < 6; i++) chk.push((pm >>> (5 * (5 - i))) & 31);
  return "klv1" + [...words, ...chk].map(v => BECH32[v]).join("");
}

// ---- BLAKE2b (RFC 7693) ---------------------------------------------------------------------------
const IV = [0xF3BCC908, 0x6A09E667, 0x84CAA73B, 0xBB67AE85, 0xFE94F82B, 0x3C6EF372, 0x5F1D36F1, 0xA54FF53A, 0xADE682D1, 0x510E527F, 0x2B3E6C1F, 0x9B05688C, 0xFB41BD6B, 0x1F83D9AB, 0x137E2179, 0x5BE0CD19];
const SIGMA = [0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3,11,8,12,0,5,2,15,13,10,14,3,6,7,1,9,4,7,9,3,1,13,12,11,14,2,6,5,10,4,0,15,8,9,0,5,7,2,4,10,15,14,1,11,12,6,8,3,13,2,12,6,10,0,11,8,3,4,13,7,5,15,14,1,9,12,5,1,15,14,13,4,10,0,7,6,3,9,2,8,11,13,11,7,14,12,1,3,9,5,0,15,4,8,6,2,10,6,15,14,9,11,3,0,8,12,2,13,7,1,4,10,5,10,2,8,4,7,6,1,5,15,11,9,14,3,12,13,0,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,14,10,4,8,9,15,13,6,1,12,0,2,11,7,5,3].map(x => x * 2);
function add64(v, a, b) { const o0 = v[a] + v[b]; let o1 = v[a + 1] + v[b + 1]; if (o0 >= 0x100000000) o1++; v[a] = o0; v[a + 1] = o1; }
function add64c(v, a, b0, b1) { let o0 = v[a] + b0; if (b0 < 0) o0 += 0x100000000; let o1 = v[a + 1] + b1; if (o0 >= 0x100000000) o1++; v[a] = o0; v[a + 1] = o1; }
function mix(v, m, a, b, c, d, ix, iy) {
  add64(v, a, b); add64c(v, a, m[ix], m[ix + 1]);
  let x0 = v[d] ^ v[a], x1 = v[d + 1] ^ v[a + 1]; v[d] = x1; v[d + 1] = x0;
  add64(v, c, d);
  x0 = v[b] ^ v[c]; x1 = v[b + 1] ^ v[c + 1]; v[b] = (x0 >>> 24) ^ (x1 << 8); v[b + 1] = (x1 >>> 24) ^ (x0 << 8);
  add64(v, a, b); add64c(v, a, m[iy], m[iy + 1]);
  x0 = v[d] ^ v[a]; x1 = v[d + 1] ^ v[a + 1]; v[d] = (x0 >>> 16) ^ (x1 << 16); v[d + 1] = (x1 >>> 16) ^ (x0 << 16);
  add64(v, c, d);
  x0 = v[b] ^ v[c]; x1 = v[b + 1] ^ v[c + 1]; v[b] = (x1 >>> 31) ^ (x0 << 1); v[b + 1] = (x0 >>> 31) ^ (x1 << 1);
}
export function blake2b256(input) {
  const outlen = 32, h = new Uint32Array(IV); h[0] ^= 0x01010000 ^ outlen;
  const v = new Uint32Array(32), m = new Uint32Array(32), block = new Uint8Array(128);
  let t = 0, c = 0;
  const compress = last => {
    for (let i = 0; i < 16; i++) { v[i] = h[i]; v[i + 16] = IV[i]; }
    v[24] ^= t; v[25] ^= t / 0x100000000;
    if (last) { v[28] = ~v[28]; v[29] = ~v[29]; }
    for (let i = 0; i < 32; i++) m[i] = block[i * 4] ^ (block[i * 4 + 1] << 8) ^ (block[i * 4 + 2] << 16) ^ (block[i * 4 + 3] << 24);
    for (let r = 0; r < 12; r++) {
      const s = r * 16;
      mix(v, m, 0, 8, 16, 24, SIGMA[s], SIGMA[s + 1]); mix(v, m, 2, 10, 18, 26, SIGMA[s + 2], SIGMA[s + 3]);
      mix(v, m, 4, 12, 20, 28, SIGMA[s + 4], SIGMA[s + 5]); mix(v, m, 6, 14, 22, 30, SIGMA[s + 6], SIGMA[s + 7]);
      mix(v, m, 0, 10, 20, 30, SIGMA[s + 8], SIGMA[s + 9]); mix(v, m, 2, 12, 22, 24, SIGMA[s + 10], SIGMA[s + 11]);
      mix(v, m, 4, 14, 16, 26, SIGMA[s + 12], SIGMA[s + 13]); mix(v, m, 6, 8, 18, 28, SIGMA[s + 14], SIGMA[s + 15]);
    }
    for (let i = 0; i < 16; i++) h[i] ^= v[i] ^ v[i + 16];
  };
  for (let i = 0; i < input.length; i++) { if (c === 128) { t += c; compress(false); c = 0; } block[c++] = input[i]; }
  t += c; while (c < 128) block[c++] = 0; compress(true);
  const out = new Uint8Array(outlen);
  for (let i = 0; i < outlen; i++) out[i] = h[i >> 2] >> (8 * (i & 3));
  return out;
}

// ---- Klever transaction encoding (protobuf, same bytes as klever-go) --------------------------------
// Field numbers from klever-go data/transaction: Raw{Nonce=1, Sender=2, Contract=6, PermissionID=7,
// Data=10, KAppFee=13, BandwidthFee=14, Version=15, ChainID=16, KDAFee=17}, TXContract{Type=1,
// Parameter=2 (Any)}, Any{type_url=1, value=2}, TransferContract{ToAddress=1, AssetID=2, Amount=3}.
// The tests check this against a real mainnet transaction (hash and signature).
function varint(n) {
  let v = BigInt(n); const out = [];
  while (v >= 0x80n) { out.push(Number(v & 0x7fn) | 0x80); v >>= 7n; }
  out.push(Number(v)); return out;
}
class ProtoWriter {
  constructor() { this.b = []; }
  num(field, n) { if (n) this.b.push(...varint(field << 3), ...varint(n)); return this; }
  bytes(field, data, always = false) { if (always || (data && data.length)) this.b.push(...varint((field << 3) | 2), ...varint(data.length), ...data); return this; }
  done() { return new Uint8Array(this.b); }
}
export function encodeTransfer({ to, assetId, amount }) {
  return new ProtoWriter().bytes(1, to).bytes(2, enc.encode(assetId)).num(3, amount).done();
}
export function encodeRawData(raw) {
  const contracts = raw.contracts.map(c => {
    const any = new ProtoWriter().bytes(1, enc.encode(TRANSFER_TYPE_URL)).bytes(2, encodeTransfer(c)).done();
    return new ProtoWriter().num(1, 0).bytes(2, any, true).done();
  });
  const w = new ProtoWriter().num(1, raw.nonce).bytes(2, raw.sender);
  for (const c of contracts) w.bytes(6, c, true);
  for (const d of raw.data || []) w.bytes(10, d, true);
  return w.num(13, raw.kAppFee).num(14, raw.bandwidthFee).num(15, raw.version).bytes(16, enc.encode(raw.chainId)).done();
}
// The JSON the node's /transaction/broadcast accepts (klever-go BroadcastTXRequest {"tx": ...}).
function broadcastJson(raw, signature) {
  return {
    RawData: {
      Nonce: raw.nonce,
      Sender: b64(raw.sender),
      Contract: raw.contracts.map(c => ({ Type: 0, Parameter: { type_url: TRANSFER_TYPE_URL, value: b64(encodeTransfer(c)) } })),
      ...(raw.data && raw.data.length ? { Data: raw.data.map(b64) } : {}),
      KAppFee: raw.kAppFee,
      BandwidthFee: raw.bandwidthFee,
      Version: raw.version,
      ChainID: b64(enc.encode(raw.chainId))
    },
    Signature: [b64(signature)]
  };
}

// ---- the rewards key -------------------------------------------------------------------------------
// REWARD_WALLET_PRIVATE_KEY: 64 hex characters (32-byte Ed25519 private key) of the DEDICATED rewards
// wallet, stored as an encrypted Cloudflare secret of THIS Worker only. REWARD_WALLET_ADDRESS: its
// public klv1 address. The signer refuses to work unless the key really belongs to that address.
async function loadKey(env) {
  const address = typeof env.REWARD_WALLET_ADDRESS === "string" ? env.REWARD_WALLET_ADDRESS.trim() : "";
  const pub = decodeAddress(address);
  let keyHex = typeof env.REWARD_WALLET_PRIVATE_KEY === "string" ? env.REWARD_WALLET_PRIVATE_KEY.trim().toLowerCase().replace(/^0x/, "") : "";
  if (/^[0-9a-f]{128}$/.test(keyHex)) {
    if (keyHex.slice(64) !== (pub ? hex(pub) : "")) return null; // 64-byte form: seed + public key
    keyHex = keyHex.slice(0, 64);
  }
  if (!pub || !/^[0-9a-f]{64}$/.test(keyHex)) return null;
  const pkcs8 = fromHex("302e020100300506032b657004220420" + keyHex);
  let privateKey, publicKey;
  try {
    privateKey = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, false, ["sign"]);
    publicKey = await crypto.subtle.importKey("raw", pub, { name: "Ed25519" }, false, ["verify"]);
    const probe = enc.encode("savo-reward-signer-key-check");
    const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, probe));
    if (!(await crypto.subtle.verify("Ed25519", publicKey, sig, probe))) return null;
  } catch { return null; }
  return { address, pub, privateKey, publicKey };
}

// ---- configuration --------------------------------------------------------------------------------
// Each asset class has a maximum per payout, a daily cap and a daily cap per recipient. A missing cap
// for KLV or NFTs means 0: that class is OFF until the owner sets it.
export function signerConfig(env) {
  const nftCollections = (typeof env.SIGNER_NFT_COLLECTIONS === "string" ? env.SIGNER_NFT_COLLECTIONS : "")
    .split(",").map(s => s.trim()).filter(s => /^[A-Z0-9]{3,10}-[A-Z0-9]{4}$/.test(s));
  return {
    paused: env.SIGNER_PAUSED === "true",
    api: (env.KLEVER_API || "https://api.mainnet.klever.org").replace(/\/+$/, ""),
    node: (env.KLEVER_NODE || "https://node.mainnet.klever.org").replace(/\/+$/, ""),
    chainId: env.KLEVER_CHAIN_ID || "108",
    maxFeeUnits: intEnv(env, "SIGNER_MAX_FEE_KLV_UNITS", 5 * 1000000, 20 * 1000000),
    classes: {
      savo: {
        maxPer: intEnv(env, "SIGNER_SAVO_MAX_PER_PAYOUT_UNITS", 100 * 1000, HARD_MAX.savoUnits),
        dailyCap: intEnv(env, "SIGNER_SAVO_DAILY_CAP_UNITS", 1000 * 1000, 10000 * 1000),
        perWalletDay: intEnv(env, "SIGNER_SAVO_PER_WALLET_DAY_UNITS", 100 * 1000, HARD_MAX.savoUnits)
      },
      klv: {
        maxPer: intEnv(env, "SIGNER_KLV_MAX_PER_PAYOUT_UNITS", 0, HARD_MAX.klvUnits),
        dailyCap: intEnv(env, "SIGNER_KLV_DAILY_CAP_UNITS", 0, 10000 * 1000000),
        perWalletDay: intEnv(env, "SIGNER_KLV_PER_WALLET_DAY_UNITS", 0, HARD_MAX.klvUnits)
      },
      nft: {
        maxPer: 1,
        dailyCap: intEnv(env, "SIGNER_NFT_DAILY_CAP", 0, 100),
        perWalletDay: intEnv(env, "SIGNER_NFT_PER_WALLET_DAY", 0, 5)
      }
    },
    nftCollections
  };
}
// Which class an asset id belongs to, or null if this signer may never send it.
export function assetClass(assetId, cfg) {
  if (assetId === SAVO_ASSET) return "savo";
  if (assetId === "KLV") return "klv";
  const m = typeof assetId === "string" && assetId.match(/^([A-Z0-9]{3,10}-[A-Z0-9]{4})\/(\d{1,12})$/);
  if (m && cfg.nftCollections.includes(m[1]) && Number(m[2]) > 0) return "nft";
  return null;
}

// ---- blockchain access ------------------------------------------------------------------------------
async function getJson(url, init) {
  const r = await fetch(url, { ...init, headers: { Accept: "application/json", ...(init && init.body ? { "Content-Type": "application/json" } : {}) } });
  let body = null; try { body = await r.json(); } catch {}
  return { status: r.status, ok: r.ok, body };
}
async function readAccount(cfg, address) {
  const { ok, status, body } = await getJson(cfg.api + "/v1.0/address/" + address);
  const acc = body && body.data && body.data.account;
  if (!ok || !acc) {
    if (status === 404) return { nonce: 0, assets: {} }; // a brand-new account
    throw new Error("account lookup failed");
  }
  const nonce = Number(acc.nonce || 0);
  if (!Number.isSafeInteger(nonce) || nonce < 0) throw new Error("bad nonce");
  const assets = {};
  for (const [id, a] of Object.entries(acc.assets || {})) assets[id] = Number(a && a.balance) || 0;
  if (assets.KLV === undefined) assets.KLV = Number(acc.balance) || 0;
  return { nonce, assets };
}
async function readTx(cfg, hash) {
  const { ok, status, body } = await getJson(cfg.api + "/v1.0/transaction/" + hash);
  const tx = body && body.data && body.data.transaction;
  if (ok && tx) return tx;
  if (status === 404 || status === 400 || status >= 500 || (body && /not found/i.test(String(body.error || "")))) return null;
  throw new Error("transaction lookup failed");
}
// Asks the node to build the same transfer, only to learn the current fees (and, when it returns
// one, to compare its hash with ours). What gets signed is always built here, from our own values.
async function nodeFees(cfg, sender, nonce, contract) {
  const { ok, body } = await getJson(cfg.node + "/transaction/send", {
    method: "POST",
    body: JSON.stringify({ type: 0, sender, nonce, contracts: [{ toAddress: contract.toAddress, assetId: contract.assetId, amount: contract.amount }] })
  });
  const result = body && body.data && body.data.result;
  const raw = result && (result.RawData || result.rawData);
  const kAppFee = raw && Number(raw.KAppFee ?? raw.kAppFee);
  const bandwidthFee = raw && Number(raw.BandwidthFee ?? raw.bandwidthFee);
  if (!ok || !Number.isSafeInteger(kAppFee) || !Number.isSafeInteger(bandwidthFee) || kAppFee < 0 || bandwidthFee < 0) throw new Error("fee lookup failed");
  return { kAppFee, bandwidthFee, nodeHash: typeof (body.data.txHash) === "string" ? body.data.txHash.toLowerCase() : null };
}
async function broadcast(cfg, txJson) {
  const { ok, body } = await getJson(cfg.node + "/transaction/broadcast", { method: "POST", body: JSON.stringify({ tx: txJson }) });
  const hash = body && body.data && body.data.txHash;
  if (!ok) throw new Error(String((body && body.error) || "broadcast refused").slice(0, 200));
  return typeof hash === "string" ? hash.toLowerCase() : null;
}
// The asset a confirmed transfer moved: the contract's assetId, or the matching Transfer receipt.
function movedAsset(tx, index) {
  const c = Array.isArray(tx.contract) ? tx.contract[index] : null;
  const p = c && c.parameter;
  if (!p) return null;
  if (typeof p.assetId === "string" && p.assetId) return p.assetId;
  const r = (Array.isArray(tx.receipts) ? tx.receipts : []).find(x => x && Number(x.type) === 0 && Number(x.cID) === index &&
    x.from === tx.sender && x.to === p.toAddress && Number(x.value) === Number(p.amount) && typeof x.assetId === "string");
  return r ? r.assetId : null;
}
function txMatches(tx, rec, attempt, sender) {
  const c = Array.isArray(tx.contract) ? tx.contract : [];
  return tx.sender === sender && Number(tx.nonce) === attempt.nonce && c.length === 1 && Number(c[0].type) === 0 &&
    c[0].parameter && c[0].parameter.toAddress === rec.to && Number(c[0].parameter.amount) === rec.units && movedAsset(tx, 0) === rec.assetId;
}

// ---- the Durable Object -------------------------------------------------------------------------------
export class RewardSigner {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.queue = Promise.resolve();
  }
  // One request at a time, also across awaits on the network.
  serial(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }
  async fetch(request) {
    const url = new URL(request.url);
    let body = {};
    if (request.method === "POST") { try { body = await request.json(); } catch { return reply({ status: "refused", error: "bad json" }, 400); } }
    try {
      if (url.pathname === "/payout" && request.method === "POST") return reply(await this.serial(() => this.payout(body)));
      // Operational visibility and recovery are privileged actions. The game Worker shared token
      // must never be sufficient to inspect signer state or clear an emergency halt.
      if ((url.pathname === "/status" && request.method === "GET") ||
          (url.pathname === "/resume" && request.method === "POST")) {
        if (!safeEqual(request.headers.get("X-Signer-Admin-Token") || "", this.env.SIGNER_ADMIN_SECRET || "")) {
          return reply({ status: "refused", error: "admin authorization required" }, 403);
        }
        if (url.pathname === "/status") return reply(await this.serial(() => this.status()));
        return reply(await this.serial(() => this.resume()));
      }
    } catch (error) {
      // Network or API trouble: nothing was decided, the caller simply tries again later.
      return reply({ status: "unavailable", error: String(error && error.message || error).slice(0, 200) }, 503);
    }
    return reply({ status: "refused", error: "not found" }, 404);
  }

  async status() {
    const cfg = signerConfig(this.env);
    const key = await loadKey(this.env);
    const s = this.state.storage;
    const day = utcDay(Date.now());
    const used = {};
    for (const cls of ["savo", "klv", "nft"]) used[cls] = (await s.get("d:" + day + ":" + cls)) || 0;
    const halt = await s.get("halt");
    return { status: "ok", configured: !!key, address: key ? key.address : null, paused: cfg.paused || !!halt, halt: halt || null,
      inflight: (await s.get("inflight")) || null, day, used, caps: cfg.classes };
  }
  // Clears an automatic pause. Only reachable through the private binding, used by the owner's tools.
  async resume() { await this.state.storage.delete("halt"); return { status: "ok" }; }

  async halt(reason) { await this.state.storage.put("halt", { reason, at: Date.now() }); }

  async payout(req) {
    const cfg = signerConfig(this.env);
    const s = this.state.storage;
    if (cfg.paused) return { status: "paused" };
    const halted = await s.get("halt");
    if (halted) return { status: "paused", error: halted.reason };
    const key = await loadKey(this.env);
    if (!key) return { status: "refused", error: "signer not configured" };

    // ---- validate the request (the game Worker is trusted for nothing) ----
    const id = typeof req.payoutId === "string" ? req.payoutId : "";
    const to = typeof req.to === "string" ? req.to.trim() : "";
    const assetId = typeof req.assetId === "string" ? req.assetId : "";
    const units = Number(req.units);
    const cls = assetClass(assetId, cfg);
    if (!/^[0-9a-f]{24}$/.test(id)) return { status: "refused", error: "bad payout id" };
    if (!decodeAddress(to)) return { status: "refused", error: "invalid recipient address" };
    if (to === key.address) return { status: "refused", error: "recipient is the rewards wallet" };
    if (!cls) return { status: "refused", error: "asset not allowed" };
    const rules = cfg.classes[cls];
    if (!Number.isSafeInteger(units) || units < 1 || units > rules.maxPer) return { status: "refused", error: "amount not allowed" };

    let rec = await s.get("p:" + id);
    if (rec && (rec.to !== to || rec.assetId !== assetId || rec.units !== units)) return { status: "refused", error: "payout id already used for a different payment" };
    if (rec && rec.state === "confirmed") return { status: "confirmed", txHash: rec.txHash, attempts: rec.attempts.length };
    if (rec && rec.state === "review") return { status: "review", error: rec.reason };

    // ---- another payout's transaction is still in flight: settle it first ----
    const inflight = await s.get("inflight");
    if (inflight && inflight !== id) {
      const other = await s.get("p:" + inflight);
      const settled = other ? await this.settle(other, key, cfg) : { done: true };
      if (!settled.done) return { status: "busy" };
      rec = await s.get("p:" + id);
    }

    // ---- this payout already has a transaction: never sign another while it can still execute ----
    if (rec && rec.attempts.length) {
      const r = await this.settle(rec, key, cfg);
      rec = await s.get("p:" + id);
      if (!r.done) return { status: "pending", txHash: rec.attempts[rec.attempts.length - 1].hash, attempts: rec.attempts.length };
      if (rec.state === "confirmed") return { status: "confirmed", txHash: rec.txHash, attempts: rec.attempts.length };
      if (rec.state === "review") return { status: "review", error: rec.reason };
      // The last transaction FAILED on chain: a new one may be signed below.
    }

    // ---- limits for a payout seen for the first time ----
    const now = Date.now();
    const day = rec ? rec.day : utcDay(now);
    const dayKey = "d:" + day + ":" + cls, walletKey = "w:" + day + ":" + cls + ":" + to;
    if (!rec) {
      const usedDay = (await s.get(dayKey)) || 0, usedWallet = (await s.get(walletKey)) || 0;
      if (usedDay + units > rules.dailyCap) return { status: "limit", error: "daily cap reached" };
      if (usedWallet + units > rules.perWalletDay) return { status: "limit", error: "recipient daily cap reached" };
    }

    // ---- funds and nonce ----
    const account = await readAccount(cfg, key.address);
    const need = { [assetId]: units };
    need.KLV = (need.KLV || 0) + cfg.maxFeeUnits;
    for (const [a, u] of Object.entries(need)) if ((account.assets[a] || 0) < u) return { status: "insufficient_funds", asset: a };
    const lastNonce = await s.get("lastNonce");
    if (typeof lastNonce === "number" && account.nonce <= lastNonce) return { status: "pending", error: "waiting for the network to show the previous transaction" };

    // ---- build, check, sign ----
    const contract = { toAddress: to, assetId, amount: units };
    const fees = await nodeFees(cfg, key.address, account.nonce, contract);
    if (fees.kAppFee + fees.bandwidthFee > cfg.maxFeeUnits) return { status: "unavailable", error: "network fee above the limit" };
    const raw = { nonce: account.nonce, sender: key.pub, contracts: [{ to: decodeAddress(to), assetId, amount: units }],
      kAppFee: fees.kAppFee, bandwidthFee: fees.bandwidthFee, version: 1, chainId: cfg.chainId };
    const hashBytes = blake2b256(encodeRawData(raw));
    const hash = hex(hashBytes);
    if (fees.nodeHash && fees.nodeHash !== hash) {
      // The node describes the transaction differently from us. Stop everything: a person must look.
      await this.halt("node hash mismatch");
      return { status: "paused", error: "node hash mismatch" };
    }
    const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", key.privateKey, hashBytes));
    if (!(await crypto.subtle.verify("Ed25519", key.publicKey, signature, hashBytes))) return { status: "refused", error: "signature check failed" };

    const attempt = { n: (rec ? rec.attempts.length : 0) + 1, nonce: account.nonce, hash, tx: broadcastJson(raw, signature), status: "signed", at: now, sentAt: 0 };
    const next = rec ? { ...rec, attempts: [...rec.attempts, attempt] } : { id, to, assetId, units, cls, day, createdAt: now, state: "open", attempts: [attempt] };
    // Stored (atomically, with the counters) BEFORE it is sent.
    const writes = { ["p:" + id]: next, inflight: id, lastNonce: account.nonce };
    if (!rec) {
      writes[dayKey] = ((await s.get(dayKey)) || 0) + units;
      writes[walletKey] = ((await s.get(walletKey)) || 0) + units;
    }
    await s.put(writes);

    await this.send(next);
    return { status: "pending", txHash: hash, attempts: next.attempts.length };
  }

  // Sends the last stored transaction (again). Same bytes, same hash: never a second payment.
  async send(rec) {
    const s = this.state.storage;
    const a = rec.attempts[rec.attempts.length - 1];
    const cfg = signerConfig(this.env);
    try {
      const got = await broadcast(cfg, a.tx);
      a.status = "broadcast"; a.sentAt = Date.now(); a.error = null;
      if (got && got !== a.hash) { await this.halt("broadcast hash mismatch"); a.error = "hash mismatch"; }
    } catch (error) {
      a.sentAt = Date.now(); a.error = String(error && error.message || error).slice(0, 200);
    }
    await s.put("p:" + rec.id, rec);
  }

  // Looks at the payout's last transaction on chain. done=true when no transaction of this payout can
  // execute any more (it is confirmed, it failed, or it went to review).
  async settle(rec, key, cfg) {
    const s = this.state.storage;
    const a = rec.attempts[rec.attempts.length - 1];
    if (!a || rec.state !== "open") return { done: true };
    const tx = await readTx(cfg, a.hash);
    if (tx) {
      const ok = tx.status === "success" && (!tx.resultCode || tx.resultCode === "Ok");
      if (ok && txMatches(tx, rec, a, key.address)) {
        a.status = "success";
        rec.state = "confirmed"; rec.txHash = a.hash; rec.confirmedAt = Date.now();
      } else if (ok) {
        // Our hash, but not the transfer we signed? This must never happen: stop and ask a person.
        rec.state = "review"; rec.reason = "confirmed transaction does not match";
        await this.halt("confirmed transaction does not match " + rec.id);
      } else {
        a.status = "fail";
        if (rec.attempts.length >= MAX_ATTEMPTS) { rec.state = "review"; rec.reason = "failed " + MAX_ATTEMPTS + " times"; }
      }
      await s.put({ ["p:" + rec.id]: rec, inflight: null });
      return { done: true };
    }
    // Not visible yet. If the account nonce moved past it, it executed and the indexer is behind.
    const account = await readAccount(cfg, key.address);
    if (account.nonce > a.nonce) {
      if (Date.now() - a.at > REVIEW_AFTER_MS) {
        rec.state = "review"; rec.reason = "executed but not visible after 1 hour";
        await s.put({ ["p:" + rec.id]: rec, inflight: null });
        return { done: true };
      }
      return { done: false };
    }
    // Not executed after an hour of resending: the network keeps refusing it. Stop and ask a person
    // (the signer pauses, so no other transaction takes this nonce while someone looks).
    if (Date.now() - a.at > REVIEW_AFTER_MS) {
      rec.state = "review"; rec.reason = "not accepted by the network after 1 hour: " + (a.error || "unknown");
      await s.put({ ["p:" + rec.id]: rec });
      await this.halt("payout " + rec.id + " was not accepted by the network");
      return { done: false };
    }
    // Not executed yet: send the very same transaction again.
    if (Date.now() - (a.sentAt || 0) >= REBROADCAST_AFTER_MS) await this.send(rec);
    return { done: false };
  }
}

function reply(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

// The Worker itself: no public use. Only the game Worker, through the private service binding and
// with the shared token, reaches the Durable Object.
export default {
  async fetch(request, env) {
    if (!safeEqual(request.headers.get("X-Signer-Token") || "", env.SIGNER_SHARED_SECRET || "")) return reply({ status: "refused", error: "forbidden" }, 403);
    const id = env.REWARD_SIGNER.idFromName("rewards-wallet");
    return env.REWARD_SIGNER.get(id).fetch(request);
  }
};
