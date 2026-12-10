// A small simulated Klever blockchain for tests: accounts with nonces and balances, the node's
// /transaction/send (fees) and /transaction/broadcast, and the API's account and transaction lookups.
// Broadcast checks the Ed25519 signature over BLAKE2b-256 of the encoded RawData, executes each nonce
// exactly once, and can be told to misbehave (lost responses, failed transactions, slow indexer...).
import { blake2b256, encodeRawData, decodeAddress, encodeAddress } from "../../../signer/index.js";

export const API = "https://api.sim.test";
export const NODE = "https://node.sim.test";
export const FEES = { kAppFee: 1000000, bandwidthFee: 2232000 };

const hex = b => Buffer.from(b).toString("hex");
const unb64 = s => new Uint8Array(Buffer.from(s, "base64"));

function readVarint(buf, pos) { let v = 0n, shift = 0n, b; do { b = buf[pos++]; v |= BigInt(b & 0x7f) << shift; shift += 7n; } while (b & 0x80); return [v, pos]; }
function decodeTransfer(bytes) {
  const out = {}; let pos = 0;
  while (pos < bytes.length) {
    let key; [key, pos] = readVarint(bytes, pos);
    const field = Number(key >> 3n), wire = Number(key & 7n);
    if (wire === 0) { let v; [v, pos] = readVarint(bytes, pos); if (field === 3) out.amount = Number(v); }
    else if (wire === 2) { let len; [len, pos] = readVarint(bytes, pos); const data = bytes.slice(pos, pos + Number(len)); pos += Number(len);
      if (field === 1) out.to = data; if (field === 2) out.assetId = new TextDecoder().decode(data); }
    else throw new Error("bad wire type");
  }
  return out;
}

export async function newKeypair() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { privateKeyHex: hex(pkcs8.slice(-32)), address: encodeAddress(pub), pub };
}
export function randomAddress() { return encodeAddress(crypto.getRandomValues(new Uint8Array(32))); }

export class KleverSim {
  constructor() {
    this.accounts = new Map(); // address -> { nonce, assets: {id: balance} }
    this.txs = new Map();      // hash -> executed tx (API shape)
    this.mempool = new Map();  // address -> Map(nonce -> { hash, raw })
    this.broadcasts = 0;
    this.transfers = [];       // every successful transfer: { hash, from, to, assetId, amount }
    // Misbehaviour switches (each consumed once unless noted).
    this.dropNextBroadcast = false;   // network error before the node sees it
    this.loseNextResponse = false;    // the node executes it, but the answer is lost
    this.failNext = false;            // the next executed transaction fails on chain (nonce and fee consumed)
    this.rejectBroadcast = null;      // string: every broadcast is refused with this error (until cleared)
    this.indexLag = 0;                // an executed transaction stays invisible for this many lookups
    this.nodeHash = false;            // /transaction/send also returns the node's own hash
    this.nodeHashOverride = null;     // ... or this wrong one
    this.down = false;                // API and node unreachable
  }
  account(address) {
    if (!this.accounts.has(address)) this.accounts.set(address, { nonce: 0, assets: {} });
    return this.accounts.get(address);
  }
  fund(address, assetId, units) { const a = this.account(address); a.assets[assetId] = (a.assets[assetId] || 0) + units; }
  balance(address, assetId) { return this.account(address).assets[assetId] || 0; }
  received(address, assetId) { return this.transfers.filter(t => t.to === address && t.assetId === assetId).reduce((s, t) => s + t.amount, 0); }

  execute(entry) {
    const { raw, hash, sender, contract } = entry;
    const acc = this.account(sender);
    const fee = raw.KAppFee + raw.BandwidthFee;
    if (this.failAll) this.failNext = true; // test switch: every executed transaction fails on chain
    let ok = !this.failNext && (acc.assets.KLV || 0) >= fee + (contract.assetId === "KLV" ? contract.amount : 0) &&
      (contract.assetId === "KLV" || (acc.assets[contract.assetId] || 0) >= contract.amount);
    if (this.failNext) this.failNext = false;
    acc.nonce++;
    acc.assets.KLV = Math.max(0, (acc.assets.KLV || 0) - fee);
    if (ok) {
      acc.assets[contract.assetId] = (acc.assets[contract.assetId] || 0) - contract.amount;
      this.fund(contract.to, contract.assetId, contract.amount);
      this.transfers.push({ hash, from: sender, to: contract.to, assetId: contract.assetId, amount: contract.amount });
    }
    // The real API sometimes omits assetId for KLV and only the receipt carries it.
    const parameter = { amount: contract.amount, toAddress: contract.to, ...(contract.assetId === "KLV" ? {} : { assetId: contract.assetId }) };
    this.txs.set(hash, {
      hash, sender, nonce: raw.Nonce, status: ok ? "success" : "fail", resultCode: ok ? "Ok" : "Failed", timestamp: Math.floor(Date.now() / 1000),
      contract: [{ type: 0, typeString: "TransferContractType", parameter }],
      receipts: ok ? [{ type: 0, cID: 0, from: sender, to: contract.to, value: contract.amount, assetId: contract.assetId }] : [],
      hiddenFor: this.indexLag
    });
  }
  drain(sender) {
    const pool = this.mempool.get(sender);
    if (!pool) return;
    for (;;) {
      const acc = this.account(sender);
      const next = pool.get(acc.nonce);
      if (!next) break;
      pool.delete(acc.nonce);
      this.execute(next);
    }
  }
  async broadcast(body) {
    this.broadcasts++;
    const tx = body && body.tx;
    const r = tx && tx.RawData;
    if (!r || !Array.isArray(tx.Signature) || tx.Signature.length !== 1) return [400, { error: "nil transaction" }];
    const senderPub = unb64(r.Sender);
    const sender = encodeAddress(senderPub);
    if (r.Contract.length !== 1 || r.Contract[0].Parameter.type_url !== "type.googleapis.com/proto.TransferContract") return [400, { error: "bad contract" }];
    const t = decodeTransfer(unb64(r.Contract[0].Parameter.value));
    const contract = { to: encodeAddress(t.to), assetId: t.assetId, amount: t.amount };
    const bytes = encodeRawData({ nonce: r.Nonce, sender: senderPub, contracts: [{ to: t.to, assetId: t.assetId, amount: t.amount }],
      data: (r.Data || []).map(unb64), kAppFee: r.KAppFee, bandwidthFee: r.BandwidthFee, version: r.Version, chainId: new TextDecoder().decode(unb64(r.ChainID)) });
    const hashBytes = blake2b256(bytes), hash = hex(hashBytes);
    const key = await crypto.subtle.importKey("raw", senderPub, { name: "Ed25519" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, unb64(tx.Signature[0]), hashBytes))) return [400, { error: "invalid signature" }];
    if (this.rejectBroadcast) return [400, { error: this.rejectBroadcast }];
    if (this.txs.has(hash)) return [200, { data: { txHash: hash } }]; // already executed: same answer, nothing new
    const acc = this.account(sender);
    if (r.Nonce < acc.nonce) return [400, { error: "nonce too low" }];
    if (!this.mempool.has(sender)) this.mempool.set(sender, new Map());
    const pool = this.mempool.get(sender);
    if (!pool.has(r.Nonce)) pool.set(r.Nonce, { raw: r, hash, sender, contract });
    this.drain(sender);
    return [200, { data: { txHash: hash } }];
  }
  install() {
    const sim = this, real = globalThis.fetch;
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (!u.startsWith(API) && !u.startsWith(NODE)) return real(url, init);
      if (sim.down) throw new TypeError("fetch failed");
      if (u.startsWith(API + "/v1.0/address/")) {
        const a = sim.accounts.get(u.split("/").pop());
        if (!a) return reply(404, { data: null, error: "account not found" });
        const assets = {};
        for (const [id, bal] of Object.entries(a.assets)) assets[id] = { assetId: id, balance: bal };
        return reply(200, { data: { account: { nonce: a.nonce, balance: a.assets.KLV || 0, assets } }, code: "successful" });
      }
      if (u.startsWith(API + "/v1.0/transaction/")) {
        const t = sim.txs.get(u.split("/").pop());
        if (!t || t.hiddenFor > 0) { if (t) t.hiddenFor--; return reply(404, { data: null, error: "transaction not found" }); }
        const { hiddenFor, ...pub } = t;
        return reply(200, { data: { transaction: pub }, code: "successful" });
      }
      if (u === NODE + "/transaction/send") {
        const req = JSON.parse(init.body);
        const c = req.contracts[0];
        const raw = { Nonce: req.nonce, KAppFee: FEES.kAppFee, BandwidthFee: FEES.bandwidthFee, Version: 1 };
        let txHash;
        if (sim.nodeHashOverride) txHash = sim.nodeHashOverride;
        else if (sim.nodeHash) txHash = hex(blake2b256(encodeRawData({ nonce: req.nonce, sender: decodeAddress(req.sender),
          contracts: [{ to: decodeAddress(c.toAddress), assetId: c.assetId, amount: c.amount }], kAppFee: FEES.kAppFee, bandwidthFee: FEES.bandwidthFee, version: 1, chainId: "108" })));
        return reply(200, { data: { result: { RawData: raw }, ...(txHash ? { txHash } : {}) }, code: "successful" });
      }
      if (u === NODE + "/transaction/broadcast") {
        if (sim.dropNextBroadcast) { sim.dropNextBroadcast = false; throw new TypeError("fetch failed"); }
        const [status, body] = await sim.broadcast(JSON.parse(init.body));
        if (sim.loseNextResponse) { sim.loseNextResponse = false; throw new TypeError("connection reset"); }
        return reply(status, body);
      }
      return reply(404, { error: "unknown sim route " + u });
    };
    return () => { globalThis.fetch = real; };
  }
}

// In-memory Durable Object storage with the same get/put/delete shape as Cloudflare's.
export class MemoryStorage {
  constructor() { this.map = new Map(); }
  async get(key) { await null; const v = this.map.get(key); return v === undefined ? undefined : structuredClone(v); }
  async put(key, value) {
    await null;
    if (typeof key === "object") { for (const [k, v] of Object.entries(key)) this.map.set(k, structuredClone(v)); }
    else this.map.set(key, structuredClone(value));
  }
  async delete(key) { await null; return this.map.delete(key); }
}
