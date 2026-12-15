// Tests for "Sign in with Klever Wallet": Klever Wallet versions write the signature in different ways (a player got
// "Signature format not recognized"). The server now reads hex, base64, base64url, with spaces or line breaks, inside
// JSON, and with the public key next to the signature; every reading still has to pass the Ed25519 check against the
// wallet's own key, so forged, foreign or tampered signatures are still refused, and a challenge still works only once.
// Runs worker.js against an in-memory SQLite stand-in for D1, with a test key made here. No real wallet or D1.
//   node --test worker/tests/klever-signin.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER_PATH = path.resolve(process.env.WORKER_PATH || path.join(here, "..", "..", "worker.js"));
const worker = (await import(pathToFileURL(WORKER_PATH).href)).default;
const SECRET = "test-secret-not-used-in-production";

// The Klever message digest, taken from worker.js itself, so the test signs exactly what a Klever wallet signs.
const SRC = readFileSync(WORKER_PATH, "utf8");
const kleverMessageDigest = new Function(SRC.slice(SRC.indexOf("const KECCAK_RC"), SRC.indexOf("const SESSION_TTL_SECONDS")) + "\nreturn kleverMessageDigest;")();

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
    prepare(sql) {
      let params = [];
      const st = {
        bind(...a) { params = a; return st; },
        async first() { return sqlite.prepare(sql).get(...params) ?? null; },
        async all() { return { results: sqlite.prepare(sql).all(...params) }; },
        async run() { const i = sqlite.prepare(sql).run(...params); return { meta: { changes: Number(i.changes), last_row_id: Number(i.lastInsertRowid) } }; }
      };
      return st;
    }
  };
}

// bech32 "klv1..." address of a 32-byte public key
const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function polymod(values) {
  const G = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]; let chk = 1;
  for (const v of values) { const b = chk >> 25; chk = ((chk & 0x1ffffff) << 5) ^ v; for (let i = 0; i < 5; i++) if ((b >> i) & 1) chk ^= G[i]; }
  return chk;
}
function klvAddress(pub) {
  const data = []; let acc = 0, bits = 0;
  for (const x of pub) { acc = (acc << 8) | x; bits += 8; while (bits >= 5) { bits -= 5; data.push((acc >> bits) & 31); } }
  if (bits) data.push((acc << (5 - bits)) & 31);
  const hrp = "klv", exp = [...[...hrp].map(c => c.charCodeAt(0) >> 5), 0, ...[...hrp].map(c => c.charCodeAt(0) & 31)];
  const pm = polymod([...exp, ...data, 0, 0, 0, 0, 0, 0]) ^ 1, chk = [];
  for (let i = 0; i < 6; i++) chk.push((pm >> (5 * (5 - i))) & 31);
  return hrp + "1" + [...data, ...chk].map(v => CHARSET[v]).join("");
}
async function makeWallet() {
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { pub, address: klvAddress(pub), sign: async bytes => new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, kp.privateKey, bytes)) };
}

let ip = 0;
async function call(db, pathName, body) {
  const r = await worker.fetch(new Request("https://w.test" + pathName, {
    method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "10.1.0." + (++ip % 250) }, body: JSON.stringify(body)
  }), { DB: db, PLAYER_SESSION_SECRET: SECRET });
  return { status: r.status, data: await r.json() };
}
async function challenge(db, w) {
  const c = await call(db, "/api/auth/challenge", { walletAddress: w.address });
  assert.equal(c.status, 200, JSON.stringify(c.data));
  return c.data;
}
const verify = (db, w, nonce, signature) => call(db, "/api/auth/verify", { walletAddress: w.address, nonce, signature });
const hex = b => Buffer.from(b).toString("hex");
const b64 = b => Buffer.from(b).toString("base64");
const b64url = b => Buffer.from(b).toString("base64url");
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

// Every way of writing the same signature that the server should read.
const WAYS = {
  "hex (as before)": (s) => hex(s),
  "hex with 0x (as before)": (s) => "0x" + hex(s),
  "base64url without padding (as before)": (s) => b64url(s),
  "UPPERCASE hex": (s) => hex(s).toUpperCase(),
  "standard base64 with + / and = padding": (s) => b64(s),
  "base64 with a line break and spaces": (s) => { const t = b64(s); return " " + t.slice(0, 40) + "\n" + t.slice(40) + "\n"; },
  "hex with spaces": (s) => hex(s).match(/.{1,8}/g).join(" "),
  "JSON text {signature: hex}": (s) => JSON.stringify({ signature: hex(s) }),
  "JSON text {signature: base64}": (s) => JSON.stringify({ signature: b64(s) }),
  "JSON quoted string": (s) => JSON.stringify(hex(s)),
  "signature followed by the public key (hex, 96 bytes)": (s, pub) => hex(cat(s, pub)),
  "public key followed by the signature (base64, 96 bytes)": (s, pub) => b64(cat(pub, s)),
  "an object {signature} (not text)": (s) => ({ signature: hex(s) }),
  "a list of 64 numbers": (s) => Array.from(s),
  // Klever Wallet on Android (Xiaomi 14, 2026-12-15 log: 172 characters, base64 with + / =)
  "base64 of the hex text (Klever Wallet on Android, 172 characters)": (s) => b64(Buffer.from(hex(s))),
  "base64 of the UPPERCASE hex text": (s) => b64(Buffer.from(hex(s).toUpperCase())),
  "base64 of the base64 text": (s) => b64(Buffer.from(b64(s))),
  "base64 of JSON text": (s) => b64(Buffer.from(JSON.stringify({ signature: hex(s) }))),
  "the signature followed by 64 more bytes (128 bytes, base64)": (s, pub) => b64(cat(s, pub, pub)),
  "64 bytes followed by the signature (128 bytes, hex)": (s, pub) => hex(cat(pub, pub, s))
};

for (const [digest, label] of [[true, "Klever digest"], [false, "plain message"]]) {
  for (const [way, write] of Object.entries(WAYS)) {
    test(`sign-in accepts a real signature (${label}) written as ${way}`, async () => {
      const db = makeDb(), w = await makeWallet(), c = await challenge(db, w);
      const msg = new TextEncoder().encode(c.message);
      const sig = await w.sign(digest ? kleverMessageDigest(msg) : msg);
      const r = await verify(db, w, c.nonce, write(sig, w.pub));
      assert.equal(r.status, 200, JSON.stringify(r.data));
      assert.equal(r.data.ok, true);
      assert.equal(typeof r.data.token, "string");
    });
  }
}

test("a signature by another wallet is refused in every format", async () => {
  const db = makeDb(), w = await makeWallet(), other = await makeWallet();
  for (const [way, write] of Object.entries(WAYS)) {
    const c = await challenge(db, w);
    const sig = await other.sign(kleverMessageDigest(new TextEncoder().encode(c.message)));
    const r = await verify(db, w, c.nonce, write(sig, other.pub));
    assert.equal(r.status, 401, way + " " + JSON.stringify(r.data));
    assert.equal(r.data.error, "Wallet signature could not be verified.");
  }
});

test("the Android sample has the shape seen in the log: 172 characters, base64 with + / =", async () => {
  const w = await makeWallet(), sig = await w.sign(new Uint8Array(32));
  const t = b64(Buffer.from(hex(sig)));
  assert.equal(t.length, 172);
  assert.match(t, /^[A-Za-z0-9+/]+=$/);
});

test("forged signatures encoded twice or padded to 128 bytes are refused", async () => {
  const db = makeDb(), w = await makeWallet(), other = await makeWallet();
  for (const make of [
    async c => b64(Buffer.from(hex(await other.sign(kleverMessageDigest(new TextEncoder().encode(c.message)))))),
    async () => b64(Buffer.from(hex(new Uint8Array(64)))),
    async () => b64(Buffer.from(b64(new Uint8Array(64)))),
    async () => b64(cat(w.pub, w.pub, w.pub, w.pub)),
    async () => hex(new Uint8Array(128))
  ]) {
    const c = await challenge(db, w);
    const r = await verify(db, w, c.nonce, await make(c));
    assert.equal(r.status, 401, JSON.stringify(r.data));
  }
});

test("the log of an unreadable signature also says how many bytes it decodes to, still without the content", async () => {
  const db = makeDb(), w = await makeWallet(), c = await challenge(db, w);
  const logs = []; const warn = console.warn; console.warn = (...a) => logs.push(a.join(" "));
  try { await verify(db, w, c.nonce, b64(new Uint8Array(70))); } finally { console.warn = warn; }
  assert.equal(logs.length, 1);
  assert.match(logs[0], /"base64Bytes":70/);
  assert.ok(!logs[0].includes("AAAA"));
});

test("a tampered signature or a signature of another message is refused", async () => {
  const db = makeDb(), w = await makeWallet();
  let c = await challenge(db, w);
  const sig = await w.sign(kleverMessageDigest(new TextEncoder().encode(c.message)));
  const bad = sig.slice(); bad[10] ^= 1;
  assert.equal((await verify(db, w, c.nonce, hex(bad))).status, 401);
  c = await challenge(db, w);
  const old = await w.sign(kleverMessageDigest(new TextEncoder().encode("SAVO LEGENDS sign-in\nsomething else")));
  assert.equal((await verify(db, w, c.nonce, b64(old))).status, 401);
});

test("the public key alone, zeros or the key next to a forged signature are refused", async () => {
  const db = makeDb(), w = await makeWallet();
  const c = await challenge(db, w);
  for (const s of [hex(cat(w.pub, w.pub)), hex(new Uint8Array(64)), hex(cat(new Uint8Array(64), w.pub)), b64(cat(w.pub, new Uint8Array(64)))]) {
    const r = await verify(db, w, c.nonce, s);
    assert.equal(r.status, 401, s.slice(0, 20));
  }
});

test("a challenge still works only once, whatever the format", async () => {
  const db = makeDb(), w = await makeWallet(), c = await challenge(db, w);
  const sig = await w.sign(kleverMessageDigest(new TextEncoder().encode(c.message)));
  assert.equal((await verify(db, w, c.nonce, b64(sig))).status, 200);
  const again = await verify(db, w, c.nonce, hex(sig));
  assert.equal(again.status, 401);
  assert.match(again.data.error, /already used/);
});

test("unreadable signatures still get 'Signature format not recognized', and the log never shows the signature", async () => {
  const db = makeDb(), w = await makeWallet(), c = await challenge(db, w);
  const logs = []; const warn = console.warn; console.warn = (...a) => logs.push(a.join(" "));
  try {
    for (const s of ["", "hello", "abc", "zz".repeat(10), "z!".repeat(64), hex(new Uint8Array(63)), "x".repeat(5000), { foo: 1 }, [1, 2, 3], null, 12345]) {
      const r = await verify(db, w, c.nonce, s);
      // a very long body is refused as too large where the request states its size, otherwise as unreadable
      if (typeof s === "string" && s.length > 2000) assert.ok([400, 413].includes(r.status), JSON.stringify(r.data));
      else assert.equal(r.status, 400, JSON.stringify(s).slice(0, 30) + " " + JSON.stringify(r.data));
      if (r.status === 400) assert.equal(r.data.error, "Signature format not recognized.");
    }
    const real = await w.sign(kleverMessageDigest(new TextEncoder().encode(c.message)));
    const nearly = hex(real).slice(0, 120) + "!!!!!!!!";
    assert.equal((await verify(db, w, c.nonce, nearly)).status, 400);
  } finally { console.warn = warn; }
  assert.ok(logs.length >= 9, "unreadable formats are logged");
  assert.ok(logs.every(l => l.includes("signature format not recognized") && l.includes("\"length\"")), logs.join("\n"));
  assert.ok(logs.every(l => !l.includes("zzzz") && !l.includes("z!z!") && !l.includes("hello") && !l.includes("!!!!")), "the log shows only the shape");
});

test("a wrong address or nonce is still refused before any signature check", async () => {
  const db = makeDb(), w = await makeWallet(), c = await challenge(db, w);
  const sig = hex(await w.sign(kleverMessageDigest(new TextEncoder().encode(c.message))));
  assert.equal((await call(db, "/api/auth/verify", { walletAddress: "klv1nope", nonce: c.nonce, signature: sig })).status, 400);
  assert.equal((await verify(db, w, "1234", sig)).status, 400);
  const other = await makeWallet();
  assert.equal((await call(db, "/api/auth/verify", { walletAddress: other.address, nonce: c.nonce, signature: sig })).status, 401);
});
