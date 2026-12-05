import { client } from '../fiber/nodes.js';
import { hexToBigInt } from '../fiber/ckb-address.js';

export interface SignedInvoiceRequest {
  currency: string;
  amountShannons: bigint;
  description: string;
  nodePubkey?: string;
  maxExpirySeconds: number;
  createdAfter?: number;
}

/** The trusted receiving node performs Fiber's cryptographic invoice verification. */
export async function verifySignedInvoice(address: string, expected: SignedInvoiceRequest) {
  const parsed = await client('host')
    .parseInvoice(address)
    .then((result) => result.invoice)
    .catch(() => {
      throw new Error('The wallet invoice signature could not be verified.');
    });
  if (
    !parsed.signature ||
    parsed.currency !== expected.currency ||
    hexToBigInt(parsed.amount ?? '0x0') !== expected.amountShannons
  ) {
    throw new Error('The wallet invoice has the wrong signature, network or amount.');
  }
  const attrs = parsed.data.attrs;
  if (
    attrs.some(
      (item) =>
        'feature' in item &&
        (!Array.isArray(item.feature) ||
          item.feature.some(
            (feature) => typeof feature !== 'string' || /^BASIC_MPP_(OPTIONAL|REQUIRED)$/.test(feature),
          )),
    )
  ) {
    throw new Error('Use a single-part invoice for this wallet operation.');
  }
  const keys = attrs.filter((item) => 'payee_public_key' in item);
  const descriptions = attrs.filter((item) => 'description' in item);
  const expiries = attrs.filter((item) => 'expiry_time' in item);
  if (
    keys.length !== 1 ||
    descriptions.length !== 1 ||
    expiries.length !== 1 ||
    descriptions[0]?.description !== expected.description ||
    attrs.some((item) => 'udt_script' in item)
  ) {
    throw new Error('The wallet invoice does not match this request.');
  }
  const pubkey = String(keys[0]?.payee_public_key).replace(/^0x/, '').toLowerCase();
  if (
    !/^(02|03)[0-9a-f]{64}$/.test(pubkey) ||
    (expected.nodePubkey && pubkey !== expected.nodePubkey.replace(/^0x/, '').toLowerCase())
  ) {
    throw new Error('The invoice belongs to another wallet.');
  }
  const rawTime = Number(hexToBigInt(parsed.data.timestamp));
  const time = rawTime < 100_000_000_000 ? rawTime * 1000 : rawTime;
  const seconds = Number(hexToBigInt(String(expiries[0]?.expiry_time)));
  if (
    seconds <= 0 ||
    seconds > expected.maxExpirySeconds ||
    time > Date.now() + 30_000 ||
    time + seconds * 1000 <= Date.now() ||
    (expected.createdAfter !== undefined && time < expected.createdAfter - 30_000)
  ) {
    throw new Error('The wallet invoice has expired. Create it again.');
  }
  return { nodePubkey: pubkey, paymentHash: parsed.data.payment_hash };
}
