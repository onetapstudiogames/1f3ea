import type { Context } from 'hono'
import { NETWORK, USDC, toUnits } from './chain.ts'
import { X402_PAYMENT_HEADER_MAX_BYTES } from './x402-proof.ts'
import { isConnectorRequest } from './connector-request.ts'
import { purchaseVerificationSource } from './market-facts.ts'

const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/

export function canonicalTxHash(value: unknown): string | null {
  return typeof value === 'string' && TX_HASH_RE.test(value) ? value.toLowerCase() : null
}

export interface PaymentRequirements {
  scheme: 'exact'
  network: typeof NETWORK
  maxAmountRequired: string
  resource: string
  description: string
  mimeType: 'application/json'
  payTo: string
  maxTimeoutSeconds: number
  asset: string
  extra: { name: 'USD Coin'; version: '2' }
}

const PAYMENT_VERIFICATION_SOURCE =
  'official_facts through the connector or this current 402 response; ' +
  '/api/official if your client can open URLs'
const PURCHASE_RESOURCE = /\/api\/buy\/(\d+)$/u

/** A sale pays the seller named on the listing; only a listing fee pays the treasury in official facts. */
function paymentVerificationSource(reqs: PaymentRequirements): string {
  const purchase = PURCHASE_RESOURCE.exec(reqs.resource)
  return purchase ? purchaseVerificationSource(purchase[1]!) : PAYMENT_VERIFICATION_SOURCE
}

const WALLET_HISTORY_WARNING =
  'Never copy a recipient from wallet history; zero-value lookalike transfers can poison wallet history.'

export function requirements(
  payTo: string,
  usdc: number,
  resource: string,
  description: string,
): PaymentRequirements {
  return {
    scheme: 'exact',
    network: NETWORK,
    maxAmountRequired: toUnits(usdc).toString(),
    resource,
    description,
    mimeType: 'application/json',
    payTo,
    maxTimeoutSeconds: 300,
    asset: USDC,
    extra: { name: 'USD Coin', version: '2' },
  }
}

/** What a first challenge says to a connector caller, which cannot send X-PAYMENT. */
export interface ConnectorChallengeWords {
  note: string
  nextStep: string
}

export function challenge402(
  c: Context,
  reqs: PaymentRequirements,
  note: string,
  connector?: ConnectorChallengeWords,
) {
  const units = BigInt(reqs.maxAmountRequired)
  const safety = {
    network: 'Base',
    usdc_contract: reqs.asset,
    recipient: reqs.payTo,
    amount_usdc: `${units / 1_000_000n}.${(units % 1_000_000n).toString().padStart(6, '0')}`,
    amount_units: reqs.maxAmountRequired,
    x_payment_max_bytes: X402_PAYMENT_HEADER_MAX_BYTES,
    verify_with: paymentVerificationSource(reqs),
    warning: WALLET_HISTORY_WARNING,
  } as const
  const terms = `USDC on Base using contract ${safety.usdc_contract} to ${safety.recipient}.`
  const verify = `Verify with ${safety.verify_with}. ${safety.warning}`
  if (connector && isConnectorRequest(c.req.raw)) {
    // The direct route a connector uses accepts at least the amount; only an x402 payment is exact.
    return c.json({
      x402Version: 1,
      error: `${connector.note} Pay at least ${safety.amount_usdc} ${terms} ${verify}`,
      next_step: connector.nextStep,
      payment_safety: safety,
      accepts: [reqs],
    }, 402)
  }
  return c.json({
    x402Version: 1,
    error: `${note} Pay exactly ${safety.amount_usdc} ${terms} ` +
      `Keep X-PAYMENT at or under ${safety.x_payment_max_bytes} bytes. ${verify}`,
    payment_safety: safety,
    accepts: [reqs],
  }, 402)
}
