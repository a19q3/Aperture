/**
 * Minimal CKB address codec (bech32 + payload) — no external dependencies.
 *
 * Payload layout used by the current CKB address spec and by @ckb-ccc/core:
 *
 *   0x00 | code_hash (32 bytes) | hash_type (1 byte) | args
 *
 * `hash_type` is encoded as data=0, type=1, data1=2, data2=3.
 * The human readable part is `ckb` for mainnet and `ckt` for testnet.
 *
 * We only ever need to encode/decode full addresses: Fiber nodes expose their
 * funding lock script through `node_info`, and the faucet needs an address.
 */

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GENERATOR = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
const BECH32_CONST = 0x2bc830a3; // CKB addresses use bech32m (BIP-350) checksums.

export type HashType = 'data' | 'type' | 'data1' | 'data2';

export interface CkbScript {
  code_hash: string;
  hash_type: HashType | string;
  args: string;
}

export interface DecodedAddress {
  network: 'mainnet' | 'testnet';
  codeHash: string;
  hashType: HashType;
  args: string;
}

const HASH_TYPE_TO_NUM: Record<string, number> = { data: 0, type: 1, data1: 2, data2: 3 };
const NUM_TO_HASH_TYPE: HashType[] = ['data', 'type', 'data1', 'data2'];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >> i) & 1) chk ^= GENERATOR[i]!;
  }
  return chk;
}

function hrpExpand(hrp: string): number[] {
  const ret: number[] = [];
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) >> 5);
  ret.push(0);
  for (let i = 0; i < hrp.length; i++) ret.push(hrp.charCodeAt(i) & 31);
  return ret;
}

function createChecksum(hrp: string, data: number[], constant: number): number[] {
  const values = [...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0];
  const mod = polymod(values) ^ constant;
  const ret: number[] = [];
  for (let p = 0; p < 6; p++) ret.push((mod >> (5 * (5 - p))) & 31);
  return ret;
}

function verifyChecksum(hrp: string, data: number[], constant: number): boolean {
  return polymod([...hrpExpand(hrp), ...data]) === constant;
}

function convertBits(data: Uint8Array, from: number, to: number, pad: boolean): number[] {
  let acc = 0;
  let bits = 0;
  const ret: number[] = [];
  const maxv = (1 << to) - 1;
  for (const value of data) {
    if (value < 0 || value >> from !== 0) throw new Error('invalid byte range');
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      ret.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) ret.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) {
    throw new Error('invalid padding');
  }
  return ret;
}

function bech32Encode(hrp: string, words: number[]): string {
  const combined = [...words, ...createChecksum(hrp, words, BECH32_CONST)];
  let out = hrp + '1';
  for (const d of combined) {
    if (d < 0 || d > 31) throw new Error('invalid bech32 word');
    out += CHARSET[d];
  }
  return out;
}

function bech32Decode(addr: string): { hrp: string; words: number[] } {
  const lower = addr.toLowerCase();
  if (addr !== lower && addr !== addr.toUpperCase()) throw new Error('mixed case address');
  const pos = lower.lastIndexOf('1');
  if (pos < 1 || pos + 7 > lower.length) throw new Error('invalid bech32 address');
  const hrp = lower.slice(0, pos);
  const words: number[] = [];
  for (const ch of lower.slice(pos + 1)) {
    const idx = CHARSET.indexOf(ch);
    if (idx === -1) throw new Error('invalid bech32 character');
    words.push(idx);
  }
  if (!verifyChecksum(hrp, words, BECH32_CONST)) throw new Error('invalid bech32 checksum');
  return { hrp, words: words.slice(0, words.length - 6) };
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  if (clean.length % 2 !== 0) throw new Error('odd length hex');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Encode a CKB lock script as a full address. */
export function scriptToAddress(script: CkbScript, network: 'mainnet' | 'testnet'): string {
  const codeHash = hexToBytes(script.code_hash);
  if (codeHash.length !== 32) throw new Error('code_hash must be 32 bytes');
  const hashTypeNum = HASH_TYPE_TO_NUM[script.hash_type];
  if (hashTypeNum === undefined) throw new Error(`unknown hash_type ${script.hash_type}`);
  const args = hexToBytes(script.args);
  const payload = new Uint8Array(1 + 32 + 1 + args.length);
  payload[0] = 0x00;
  payload.set(codeHash, 1);
  payload[33] = hashTypeNum;
  payload.set(args, 34);
  return bech32Encode(network === 'mainnet' ? 'ckb' : 'ckt', convertBits(payload, 8, 5, true));
}

/** Decode a full CKB address back into its lock script. */
export function addressToScript(address: string): DecodedAddress {
  const { hrp, words } = bech32Decode(address);
  if (hrp !== 'ckb' && hrp !== 'ckt') throw new Error(`unknown address prefix ${hrp}`);
  const payload = new Uint8Array(convertBits(new Uint8Array(words), 5, 8, false));
  if (payload.length < 34) throw new Error('address payload too short');
  const format = payload[0];
  if (format !== 0x00) {
    throw new Error(`unsupported address payload format 0x${format.toString(16)}`);
  }
  const hashTypeNum = payload[33]!;
  const hashType = NUM_TO_HASH_TYPE[hashTypeNum];
  if (!hashType) throw new Error(`unknown hash_type index ${hashTypeNum}`);
  return {
    network: hrp === 'ckb' ? 'mainnet' : 'testnet',
    codeHash: bytesToHex(payload.slice(1, 33)),
    hashType,
    args: bytesToHex(payload.slice(34)),
  };
}

/** Shannons -> CKB, as a decimal string with 8 significant decimals max. */
export function shannonsToCkb(shannons: bigint | string): string {
  const v = typeof shannons === 'string' ? BigInt(shannons) : shannons;
  const whole = v / 100_000_000n;
  const frac = v % 100_000_000n;
  if (frac === 0n) return whole.toString();
  return `${whole}.${frac.toString().padStart(8, '0').replace(/0+$/, '')}`;
}

export function ckbToShannons(ckb: string | number): bigint {
  const [whole, frac = ''] = String(ckb).split('.');
  const fracPadded = (frac + '00000000').slice(0, 8);
  return BigInt(whole || '0') * 100_000_000n + BigInt(fracPadded);
}

/** Hex-encoded u128 (Fiber RPC convention) -> bigint. */
export function hexToBigInt(hex: string | number | bigint): bigint {
  if (typeof hex === 'bigint') return hex;
  if (typeof hex === 'number') return BigInt(hex);
  return BigInt(hex.startsWith('0x') || hex.startsWith('0X') ? hex : `0x${hex}`);
}

export function bigIntToHex(value: bigint): string {
  return `0x${value.toString(16)}`;
}
