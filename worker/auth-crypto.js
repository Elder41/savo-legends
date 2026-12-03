const MASK = (1n << 64n) - 1n;
const ROT = [
  0, 1, 62, 28, 27,
  36, 44, 6, 55, 20,
  3, 10, 43, 25, 39,
  41, 45, 15, 21, 8,
  18, 2, 61, 56, 14
];
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an,
  0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an,
  0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n,
  0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n,
  0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
];
function rotl64(x, n) {
  if (n === 0) return x;
  const shift = BigInt(n);
  return ((x << shift) | (x >> (64n - shift))) & MASK;
}
function keccakF(state) {
  for (const rc of RC) {
    const c = new Array(5);
    const d = new Array(5);
    for (let x = 0; x < 5; x++) {
      c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    for (let x = 0; x < 5; x++) d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) state[x + 5 * y] ^= d[x];

    const b = new Array(25).fill(0n);
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        const newX = y;
        const newY = (2 * x + 3 * y) % 5;
        b[newX + 5 * newY] = rotl64(state[x + 5 * y], ROT[x + 5 * y]);
      }
    }
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        state[x + 5 * y] = b[x + 5 * y] ^ ((~b[(x + 1) % 5 + 5 * y]) & b[(x + 2) % 5 + 5 * y]);
      }
    }
    state[0] ^= rc;
  }
}
function keccak256(input) {
  const rate = 136;
  const paddedLength = Math.ceil((input.length + 1) / rate) * rate;
  const padded = new Uint8Array(paddedLength || rate);
  padded.set(input);
  padded[input.length] = 0x01;
  padded[padded.length - 1] |= 0x80;
  const state = new Array(25).fill(0n);
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < rate; i++) {
      state[Math.floor(i / 8)] ^= BigInt(padded[offset + i]) << BigInt((i % 8) * 8);
    }
    keccakF(state);
  }
  const output = new Uint8Array(32);
  for (let i = 0; i < output.length; i++) {
    output[i] = Number((state[Math.floor(i / 8)] >> BigInt((i % 8) * 8)) & 0xffn);
  }
  return output;
}

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
function bech32Polymod(values) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let chk = 1;
  for (const value of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ value;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= generators[i];
  }
  return chk >>> 0;
}
function hrpExpand(hrp) {
  const out = [];
  for (const c of hrp) out.push(c.charCodeAt(0) >>> 5);
  out.push(0);
  for (const c of hrp) out.push(c.charCodeAt(0) & 31);
  return out;
}
function convertBits(data, from, to, pad) {
  let acc = 0, bits = 0;
  const out = [];
  const maxv = (1 << to) - 1;
  for (const value of data) {
    if (value < 0 || (value >>> from) !== 0) throw new Error("Invalid address data");
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >>> bits) & maxv);
    }
  }
  if (pad) {
    if (bits) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv)) {
    throw new Error("Invalid address padding");
  }
  return Uint8Array.from(out);
}
export function decodeKleverAddress(address) {
  if (typeof address !== "string" || address.length < 8 || address.length > 90 ||
      address !== address.toLowerCase() || address.includes("1") === false) {
    throw new Error("Invalid Klever address");
  }
  const separator = address.lastIndexOf("1");
  const hrp = address.slice(0, separator);
  const dataText = address.slice(separator + 1);
  if (hrp !== "klv" || dataText.length < 6) throw new Error("Invalid Klever address");
  const data = [];
  for (const char of dataText) {
    const value = BECH32_CHARSET.indexOf(char);
    if (value < 0) throw new Error("Invalid Klever address");
    data.push(value);
  }
  if (bech32Polymod([...hrpExpand(hrp), ...data]) !== 1) throw new Error("Invalid Klever address checksum");
  const publicKey = convertBits(data.slice(0, -6), 5, 8, false);
  if (publicKey.length !== 32) throw new Error("Unexpected Klever public-key length");
  return publicKey;
}
function decodeHex(value) {
  if (!/^[0-9a-fA-F]{128}$/.test(value)) throw new Error("Invalid signature encoding");
  const out = new Uint8Array(64);
  for (let i = 0; i < 64; i++) out[i] = parseInt(value.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function decodeSignature(value) {
  if (typeof value !== "string" || value.length > 512) throw new Error("Invalid signature");
  if (/^[0-9a-fA-F]{128}$/.test(value)) return decodeHex(value);
  let raw;
  try {
    const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    raw = Uint8Array.from(atob(padded), c => c.charCodeAt(0));
  } catch {
    throw new Error("Invalid signature encoding");
  }
  if (raw.length === 64) return raw;
  if (raw.length === 128) {
    const hexText = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    return decodeHex(hexText);
  }
  throw new Error("Unsupported signature encoding");
}
export async function verifyKleverMessage(address, message, signature) {
  const publicKey = decodeKleverAddress(address);
  const messageBytes = new TextEncoder().encode(message);
  const prefix = new TextEncoder().encode("\x17Klever Signed Message:\n");
  const lengthText = new TextEncoder().encode(String(messageBytes.length));
  const payload = new Uint8Array(prefix.length + lengthText.length + messageBytes.length);
  payload.set(prefix, 0);
  payload.set(lengthText, prefix.length);
  payload.set(messageBytes, prefix.length + lengthText.length);
  const digest = keccak256(payload);
  const sigBytes = decodeSignature(signature);
  const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes, digest);
}
