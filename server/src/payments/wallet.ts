/**
 * The renter wallet.
 *
 * In this demo the renter's Fiber node is self-hosted, so the server pays
 * invoices on the renter's behalf. That is a deployment shortcut, not a
 * product decision, so it is isolated behind this interface: a per-user wallet
 * (a browser extension, a remote node, an LSP) can be swapped in without the
 * lease state machine noticing.
 */
import { client, NODES, type NodeId } from '../fiber/nodes.js';
import { hexToBigInt } from '../fiber/ckb-address.js';
import type { PaymentResult, PaymentStatus as FiberPaymentStatus } from '../fiber/fnn.js';
import { payInvoice } from '../fiber/payments.js';

export interface WalletPayment {
  paymentHash: string;
  status: FiberPaymentStatus;
  feeShannons: string;
  failedError: string | null;
}

export interface PayOptions {
  /** Give up (and unwind the HTLC) after this many seconds. */
  timeoutSecs?: number;
  maxFeeShannons?: bigint;
}

export interface RenterWallet {
  readonly external?: boolean;
  /** Identity recorded on the lease. */
  readonly id: string;
  /** Display name recorded on captures. */
  readonly displayName: string;
  /** Pubkey refunds are keyed to. */
  nodePubkey(): Promise<string>;
  /** Start paying an invoice. Resolves as soon as the payment is in flight. */
  payInvoice(invoice: string, opts?: PayOptions): Promise<WalletPayment>;
  payment(paymentHash: string): Promise<WalletPayment>;
}

function toWalletPayment(result: PaymentResult): WalletPayment {
  return {
    paymentHash: result.payment_hash,
    status: result.status,
    feeShannons: hexToBigInt(result.fee ?? '0x0').toString(),
    failedError: result.failed_error ?? null,
  };
}

/** The demo wallet: the self-hosted `renter` Fiber node. */
export class SelfHostedRenterWallet implements RenterWallet {
  private pubkey: string | null = null;

  constructor(
    readonly id: string,
    readonly displayName: string,
    private readonly nodeId: NodeId = 'renter',
  ) {}

  private node() {
    return client(this.nodeId);
  }

  async nodePubkey(): Promise<string> {
    if (this.pubkey) return this.pubkey;
    const info = await this.node().nodeInfo();
    this.pubkey = info.pubkey;
    return this.pubkey;
  }

  async payInvoice(invoice: string, opts: PayOptions = {}): Promise<WalletPayment> {
    const result = await payInvoice(this.node(), {
      invoice,
      ...(opts.timeoutSecs ? { timeoutSecs: opts.timeoutSecs } : {}),
      ...(opts.maxFeeShannons !== undefined ? { maxFeeShannons: opts.maxFeeShannons } : {}),
    });
    return toWalletPayment(result);
  }

  async payment(paymentHash: string): Promise<WalletPayment> {
    return toWalletPayment(await this.node().getPayment(paymentHash));
  }

  /** Friendly name of the node this wallet runs on. */
  get nodeName(): string {
    return NODES[this.nodeId].name;
  }
}
