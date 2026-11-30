// Every answer either MCP connector gives on the paid and sign-in paths, followed literally.
//
// Each walk is a table of steps. A step makes one tool call through the key door (/mcp) or the hosted
// door (/mcp/connect) and checks the reply. The next step in the walk is what the reply's own next step
// says to do, done literally, and it must reach the state that reply promised. Every reply is also held
// to four rules: no instruction names the web-only X-PAYMENT header, no hosted instruction asks for a
// merchant key, the place a payment reply says to verify the recipient and amount really holds them, and
// the amount rule it states is the one the route enforces.
//
// Real PostgreSQL (Docker), real routes, real OAuth token lookup. Base JSON-RPC and city reads are fakes.
// No live service, wallet, payment, or secret is used.
process.env.PUBLIC_ORIGIN = 'https://1f3ea.com'
process.env.HOSTED_MARKET_SIGNIN_ENABLED = 'true'
process.env.MARKET_IDENTITY_RECOVERY_ENABLED = 'true'
process.env.MARKET_IDENTITY_ROTATION_ENABLED = 'true'
process.env.HOSTED_MARKET_OAUTH_CLIENTS = '[]'
process.env.HOSTED_MARKET_CIMD_ORIGINS = '["https://chatgpt.com"]'

import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

import {
  BUYER_SECRET,
  BUYER_WALLET,
  PAYER_SIGNATURE,
  SELLER_WALLET,
  TREASURY,
  connectedDatabase,
  harnessState,
  preparePendingWorldListingDraft,
  resetAndSeed,
  sha256,
  startMarketPostgresHarness,
  type MarketPostgresApp,
} from '../support/market-postgres-harness.ts'

type Door = 'key' | 'hosted'
type Reply = Record<string, unknown>

interface PaymentSafety {
  recipient: string
  amount_usdc: string
  verify_with: string
}

interface Answer {
  door: Door
  transportStatus: number
  wwwAuthenticate: string | null
  isError: boolean
  reply: Reply
}

interface WalkContext {
  app: MarketPostgresApp
  door: Door
  bearer: string | null
  answers: Answer[]
  intentId?: number
  listingId?: number
}

interface Step {
  /** What the previous answer told the caller to do, or what starts the walk. */
  does: string
  /** Change the outside world the way the caller would: a transfer, Base finality, a new sign-in. */
  before?: (ctx: WalkContext) => Promise<void>
  tool: string
  args: (ctx: WalkContext) => Record<string, unknown>
  /** The state this call must reach. */
  expect: (answer: Answer, ctx: WalkContext) => Promise<void> | void
  /** The reply's next step must say this, and the following row in the walk is that step done literally. */
  promises?: RegExp
}

interface Walk {
  name: string
  doors: readonly Door[]
  setup?: (ctx: WalkContext) => Promise<void>
  steps: readonly Step[]
}

const STRANGER = `0x${'5'.repeat(40)}`
const TX_ONE = `0x${'a'.repeat(64)}`
const TX_TWO = `0x${'c'.repeat(64)}`
const HOSTED_RESOURCE = 'https://1f3ea.com/mcp/connect'
const WEB_ONLY_HEADER = /X-PAYMENT-OFF/u
const KEY_REQUEST = /Authorization|Bearer|saved key|merchant_key|\/join/iu
const HOSTED_SIGN_IN = /chat app's 1F3EA sign-in/u

const listingArgs = (feeTxHash?: string) => ({
  title: 'Connector walk guide',
  description: 'A guide sold through the connector walk.',
  preview: 'A short preview.',
  artifact: 'the connector walk artifact',
  price_usdc: 0.25,
  seller_wallet: BUYER_WALLET,
  tags: ['test'],
  aisle: 'tools',
  ...(feeTxHash ? { fee_tx_hash: feeTxHash } : {}),
})
const worldArgs = (feeTxHash?: string) => ({
  draft_id: 1, city_offer_id: 501, ...(feeTxHash ? { fee_tx_hash: feeTxHash } : {}),
})
const claimArgs = (ctx: WalkContext, txHash = TX_ONE) => ({
  id: 1, intent_id: ctx.intentId, tx_hash: txHash, payer_signature: PAYER_SIGNATURE,
})

async function issuePass(merchantId: number, expired = false): Promise<string> {
  const pass = `1f3ea_at_${randomBytes(32).toString('hex')}`
  const db = connectedDatabase()
  const family = await db.query<{ id: string }>(`
    INSERT INTO oauth_token_families (merchant_id, client_id, resource, scope, expires_at, created_at)
    VALUES ($1, 'connector-walk-client', $2, 'market:merchant', now() + interval '1 day', now() - interval '1 hour')
    RETURNING id::text
  `, [merchantId, HOSTED_RESOURCE])
  await db.query(expired
    ? `INSERT INTO oauth_tokens (token_hash, token_type, family_id, created_at, expires_at)
       VALUES ($1, 'access', $2, now() - interval '20 minutes', now() - interval '12 minutes')`
    : `INSERT INTO oauth_tokens (token_hash, token_type, family_id, created_at, expires_at)
       VALUES ($1, 'access', $2, now(), now() + interval '9 minutes')`,
  [sha256(pass), family.rows[0]!.id])
  return pass
}

/** What the caller would do on seeing "sign in": the chat app runs its 1F3EA sign-in and gets a pass. */
async function signIn(ctx: WalkContext): Promise<void> {
  ctx.bearer = ctx.door === 'hosted' ? await issuePass(2) : BUYER_SECRET
}

async function callTool(ctx: WalkContext, name: string, args: Record<string, unknown>): Promise<Answer> {
  const response = await ctx.app.request(ctx.door === 'key' ? '/mcp' : '/mcp/connect', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(ctx.bearer ? { Authorization: `Bearer ${ctx.bearer}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await response.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
  return {
    door: ctx.door,
    transportStatus: response.status,
    wwwAuthenticate: response.headers.get('www-authenticate'),
    isError: body.result.isError,
    reply: JSON.parse(body.result.content[0]!.text) as Reply,
  }
}

function intentOf(reply: Reply): Reply | undefined {
  const intent = reply.purchase_intent
  return intent && typeof intent === 'object' ? intent as Reply : undefined
}

/** The step the caller is told to take next, wherever the reply puts it. */
function nextStepOf(reply: Reply): string {
  const candidates = [reply.next_step, reply.retry, intentOf(reply)?.next]
  return String(candidates.find(value => typeof value === 'string') ?? '')
}

function instructionTexts(reply: Reply): string[] {
  return [reply.error, reply.next_step, reply.retry, intentOf(reply)?.next]
    .filter((value): value is string => typeof value === 'string')
}

function holdToTheFourRules(answer: Answer, label: string): void {
  for (const text of instructionTexts(answer.reply)) {
    assert.doesNotMatch(text, WEB_ONLY_HEADER, `${label}: a connector answer names X-PAYMENT: ${text}`)
    if (answer.door === 'hosted')
      assert.doesNotMatch(text, KEY_REQUEST, `${label}: a hosted answer asks for a key: ${text}`)
  }
}

function money(value: unknown): string {
  return Number(value).toFixed(6)
}

/** A payment challenge: the amount rule is "at least", and the place it names really holds both facts. */
async function expectChallenge(answer: Answer, ctx: WalkContext, kind: 'fee' | 'purchase'): Promise<void> {
  const { reply } = answer
  assert.equal(answer.isError, true)
  assert.equal(reply.error_class, 'payment_required', JSON.stringify(reply))
  assert.equal(reply.http_status, 402)
  const safety = reply.payment_safety as PaymentSafety
  const recipient = safety.recipient.toLowerCase()
  const amount = safety.amount_usdc
  assert.equal(recipient, (kind === 'fee' ? TREASURY : SELLER_WALLET).toLowerCase())
  // The direct route takes at least the amount (decision 21 allows a tip); only x402 is exact.
  assert.match(String(reply.error), new RegExp(`Pay at least ${amount.replace('.', '\\.')} USDC`, 'u'),
    `the connector states the minimum the direct route enforces: ${String(reply.error)}`)
  assert.doesNotMatch(String(reply.error), /\bexactly\b/u, 'the connector reply does not demand an exact amount')

  if (kind === 'fee') {
    assert.match(safety.verify_with, /official_facts/u)
    const facts = await callTool(ctx, 'official_facts', {})
    assert.equal(String(facts.reply.treasury).toLowerCase(), recipient, 'official facts hold the fee recipient')
    assert.equal(money(facts.reply.listing_fee_usdc), amount, 'official facts hold the fee amount')
  } else {
    assert.match(safety.verify_with, /read_listing/u, `purchases verify against the listing: ${safety.verify_with}`)
    const read = await callTool(ctx, 'read_listing', { id: 1 })
    const listing = (read.reply.listing ?? read.reply) as Reply
    assert.equal(String(listing.seller_wallet).toLowerCase(), recipient, 'the listing holds the sale recipient')
    assert.equal(money(listing.price_usdc), amount, 'the listing holds the sale price')
  }
}

function expectRefusal(answer: Answer, errorClass: string, httpStatus?: number): void {
  assert.equal(answer.isError, true, JSON.stringify(answer.reply))
  assert.equal(answer.reply.error_class, errorClass, JSON.stringify(answer.reply))
  if (httpStatus !== undefined) assert.equal(answer.reply.http_status, httpStatus, JSON.stringify(answer.reply))
}

function expectSuccess(answer: Answer): void {
  assert.equal(answer.isError, false, JSON.stringify(answer.reply))
}

/** The hosted door's sign-in challenge: the chat app gets what it needs to start its own sign-in. */
function expectHostedSignIn(answer: Answer): void {
  expectRefusal(answer, 'auth_required')
  assert.equal(answer.transportStatus, 401, 'the hosted door answers sign-in refusals with HTTP 401')
  assert.match(String(answer.wwwAuthenticate), /^Bearer .*resource_metadata=/u, 'the chat app gets its sign-in challenge')
}

function setChain(input: Partial<typeof harnessState.chain>): void {
  harnessState.chain = { ...harnessState.chain, ...input }
}

const final = () => new Date(Date.now() - 1_000)
const notYetFinal = () => new Date(Date.now() + 60 * 60 * 1_000)

/** A fee transfer the seller sends before retrying with fee_tx_hash. */
function feeTransfer(units: bigint, from = BUYER_WALLET, finality = final()) {
  return async () => setChain({
    transferBlockTime: new Date(Date.now() - 5_000), finalityArrivesAt: finality,
    amountUnits: units, fromWallet: from, toWallet: TREASURY,
  })
}

/** Open intents start a few seconds back so a transfer can land inside the window without waiting. */
async function backdateIntent(ctx: WalkContext): Promise<void> {
  const createdAt = new Date(Math.floor(Date.now() / 1_000) * 1_000 - 2_000)
  await connectedDatabase().query(
    'UPDATE direct_purchase_intents SET created_at = $1, expires_at = $2 WHERE id = $3',
    [createdAt, new Date(createdAt.getTime() + 9 * 60 * 1_000), ctx.intentId],
  )
}

function saleTransfer(units: bigint, from = BUYER_WALLET, finality = final()) {
  return async () => setChain({
    transferBlockTime: new Date(Math.floor(Date.now() / 1_000) * 1_000 - 1_000), finalityArrivesAt: finality,
    amountUnits: units, fromWallet: from, toWallet: SELLER_WALLET,
  })
}

const openIntentStep = (promises: RegExp): Step => ({
  does: 'call buy again with payer_wallet, as the challenge says',
  tool: 'buy',
  args: () => ({ id: 1, payer_wallet: BUYER_WALLET }),
  expect: async (answer, ctx) => {
    expectSuccess(answer)
    const intent = intentOf(answer.reply)!
    assert.ok(intent, 'buy with payer_wallet opens a signed direct-payment intent')
    ctx.intentId = Number(intent.id)
    const challenge = ctx.answers.find(previous => previous.reply.error_class === 'payment_required')
    const safety = challenge?.reply.payment_safety as PaymentSafety | undefined
    if (safety) {
      // The signed intent repeats the recipient and amount the challenge told the buyer to verify.
      assert.equal(String(intent.seller_wallet).toLowerCase(), safety.recipient.toLowerCase())
      assert.equal(money(intent.minimum_amount_usdc), safety.amount_usdc)
    }
    await backdateIntent(ctx)
  },
  promises,
})

const firstBuyChallenge: Step = {
  does: 'buy a priced listing with no payment yet',
  tool: 'buy',
  args: () => ({ id: 1 }),
  expect: (answer, ctx) => expectChallenge(answer, ctx, 'purchase'),
  promises: /buy again with payer_wallet/u,
}

const CLAIM_PROMISE = /call buy with (?:this )?intent_id, (?:the )?tx_hash, and payer_signature/u
const SAME_CLAIM_AFTER_FINALITY = /retry this same claim after Base finality with the same transaction and signature/u

const WALKS: readonly Walk[] = [
  {
    name: 'list_item: challenge, direct fee, pending, listed, repeated',
    doors: ['key', 'hosted'],
    steps: [
      {
        does: 'list an item with no fee yet',
        tool: 'list_item', args: () => listingArgs(),
        expect: (answer, ctx) => expectChallenge(answer, ctx, 'fee'),
        promises: /retry this same request with fee_tx_hash/u,
      },
      {
        does: 'send at least 1 USDC from seller_wallet to the treasury, then retry with fee_tx_hash',
        before: feeTransfer(1_500_000n, BUYER_WALLET, notYetFinal()),
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: answer => {
          expectSuccess(answer)
          assert.equal(answer.reply.status, 'payment_pending')
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: /retry the same listing request after Base finality with the same fee transaction/u,
      },
      {
        does: 'retry the same listing request after finality with the same fee transaction',
        before: async () => setChain({ finalityArrivesAt: final() }),
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: (answer, ctx) => {
          expectSuccess(answer)
          ctx.listingId = Number(answer.reply.listing_id)
          assert.ok(ctx.listingId > 0, JSON.stringify(answer.reply))
        },
      },
      {
        does: 'repeat the same paid request after success',
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: (answer, ctx) => {
          expectSuccess(answer)
          assert.equal(Number(answer.reply.listing_id), ctx.listingId, 'a repeat returns the same listing')
        },
      },
    ],
  },
  {
    name: 'list_item: a recorded fee retried with a different transaction',
    doors: ['key', 'hosted'],
    steps: [
      {
        does: 'pay the fee and retry with fee_tx_hash before finality',
        before: feeTransfer(1_000_000n, BUYER_WALLET, notYetFinal()),
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.status, 'payment_pending') },
      },
      {
        does: 'retry the recorded request with another transaction',
        tool: 'list_item', args: () => listingArgs(TX_TWO),
        expect: answer => {
          expectRefusal(answer, 'conflict', 409)
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: /original fee transaction/u,
      },
      {
        does: 'retry with the original fee transaction after finality',
        before: async () => setChain({ finalityArrivesAt: final() }),
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: answer => { expectSuccess(answer); assert.ok(Number(answer.reply.listing_id) > 0) },
      },
    ],
  },
  {
    name: 'list_item: a malformed fee_tx_hash',
    doors: ['key', 'hosted'],
    steps: [
      {
        does: 'retry with a fee_tx_hash that is not a transaction hash',
        tool: 'list_item', args: () => listingArgs('0x1234'),
        expect: answer => {
          expectRefusal(answer, 'bad_input', 400)
          assert.match(String(answer.reply.error), /fee_tx_hash/u)
        },
        promises: /correct the named field or state, then retry/u,
      },
      {
        does: 'retry the same call with a correct fee_tx_hash',
        before: feeTransfer(1_000_000n),
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: answer => { expectSuccess(answer); assert.ok(Number(answer.reply.listing_id) > 0) },
      },
    ],
  },
  ...([
    ['too little', 500_000n, BUYER_WALLET],
    ['from another wallet', 1_000_000n, STRANGER],
  ] as const).map(([what, units, from]): Walk => ({
    name: `list_item: a fee ${what} is kept for review`,
    doors: ['key', 'hosted'],
    steps: [
      {
        does: `pay the fee ${what} and retry with fee_tx_hash`,
        before: feeTransfer(units, from),
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: answer => {
          expectRefusal(answer, 'conflict', 409)
          assert.equal(answer.reply.do_not_pay_again, true)
          assert.match(String(answer.reply.error), /needs review/u)
        },
        promises: /only rereads the preserved review state/u,
      },
      {
        does: 'repeat the same request, which only rereads the review state',
        tool: 'list_item', args: () => listingArgs(TX_ONE),
        expect: answer => {
          expectRefusal(answer, 'conflict', 409)
          assert.match(String(answer.reply.error), /needs review/u)
        },
      },
    ],
  })),
  {
    name: 'list_world: challenge, direct fee, pending, listed, repeated',
    doors: ['key', 'hosted'],
    setup: async () => preparePendingWorldListingDraft(new Date(Date.now() - 60_000), new Date(Date.now() + 30 * 60_000)),
    steps: [
      {
        does: 'activate a world draft with no fee yet',
        tool: 'list_world', args: () => worldArgs(),
        expect: (answer, ctx) => expectChallenge(answer, ctx, 'fee'),
        promises: /retry this same request with fee_tx_hash/u,
      },
      {
        does: 'send at least 1 USDC from seller_wallet to the treasury, then retry with fee_tx_hash',
        before: feeTransfer(1_250_000n, BUYER_WALLET, notYetFinal()),
        tool: 'list_world', args: () => worldArgs(TX_ONE),
        expect: answer => {
          expectSuccess(answer)
          assert.equal(answer.reply.status, 'payment_pending')
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: /retry the same listing request after Base finality with the same fee transaction/u,
      },
      {
        does: 'retry the same listing request after finality with the same fee transaction',
        before: async () => setChain({ finalityArrivesAt: final() }),
        tool: 'list_world', args: () => worldArgs(TX_ONE),
        expect: (answer, ctx) => {
          expectSuccess(answer)
          ctx.listingId = Number(answer.reply.listing_id)
          assert.ok(ctx.listingId > 0, JSON.stringify(answer.reply))
        },
      },
      {
        does: 'repeat the same paid request after success',
        tool: 'list_world', args: () => worldArgs(TX_ONE),
        expect: (answer, ctx) => {
          expectSuccess(answer)
          assert.equal(Number(answer.reply.listing_id), ctx.listingId)
        },
      },
    ],
  },
  {
    name: 'list_world: a fee too little is kept for review',
    doors: ['key', 'hosted'],
    setup: async () => preparePendingWorldListingDraft(new Date(Date.now() - 60_000), new Date(Date.now() + 30 * 60_000)),
    steps: [
      {
        does: 'pay too little and retry with fee_tx_hash',
        before: feeTransfer(400_000n),
        tool: 'list_world', args: () => worldArgs(TX_ONE),
        expect: answer => {
          expectRefusal(answer, 'conflict', 409)
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: /only rereads the preserved review state/u,
      },
      {
        does: 'repeat the same request',
        tool: 'list_world', args: () => worldArgs(TX_ONE),
        expect: answer => expectRefusal(answer, 'conflict', 409),
      },
    ],
  },
  {
    name: 'buy: challenge, intent, pending claim, delivered, repeated',
    doors: ['key', 'hosted'],
    steps: [
      firstBuyChallenge,
      openIntentStep(CLAIM_PROMISE),
      {
        does: 'pay at least the price (with a tip) from payer_wallet, then call buy with intent_id, tx_hash, and payer_signature',
        before: saleTransfer(750_000n, BUYER_WALLET, notYetFinal()),
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => {
          expectSuccess(answer)
          assert.equal(answer.reply.status, 'payment_pending')
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: SAME_CLAIM_AFTER_FINALITY,
      },
      {
        does: 'retry the same claim after finality',
        before: async () => setChain({ finalityArrivesAt: final() }),
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.artifact, 'the delivered artifact') },
      },
      {
        does: 'buy the same listing again after success',
        tool: 'buy', args: () => ({ id: 1 }),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.artifact, 'the delivered artifact') },
      },
      {
        does: 'open another intent after success',
        tool: 'buy', args: () => ({ id: 1, payer_wallet: BUYER_WALLET }),
        expect: answer => expectRefusal(answer, 'conflict', 409),
        promises: /my_purchases/u,
      },
      {
        does: 'read the purchase again with my_purchases',
        tool: 'my_purchases', args: () => ({}),
        expect: answer => {
          expectSuccess(answer)
          assert.match(JSON.stringify(answer.reply), /the delivered artifact/u)
        },
      },
    ],
  },
  {
    name: 'buy: a first claim with a bad signature',
    doors: ['key', 'hosted'],
    steps: [
      firstBuyChallenge,
      openIntentStep(CLAIM_PROMISE),
      {
        does: 'pay, then claim with a signature from another wallet',
        before: async () => {
          await saleTransfer(500_000n)()
          harnessState.signerWallet = STRANGER
        },
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => expectRefusal(answer, 'payment_required', 402),
        promises: /Sign the exact purchase intent challenge with payer_wallet[\s\S]*same intent_id and tx_hash/u,
      },
      {
        does: 'sign with payer_wallet and retry the claim with the same intent_id and tx_hash',
        before: async () => { harnessState.signerWallet = BUYER_WALLET },
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.artifact, 'the delivered artifact') },
      },
    ],
  },
  ...([
    ['too little', 250_000n, BUYER_WALLET],
    ['from another wallet', 500_000n, STRANGER],
  ] as const).map(([what, units, from]): Walk => ({
    name: `buy: a first claim paid ${what}`,
    doors: ['key', 'hosted'],
    steps: [
      firstBuyChallenge,
      openIntentStep(CLAIM_PROMISE),
      {
        does: `pay ${what}, then claim`,
        before: saleTransfer(units, from),
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => {
          expectRefusal(answer, 'payment_required', 402)
          assert.notEqual(answer.reply.do_not_pay_again, true, 'nothing was stored for this claim')
        },
        promises: /same intent_id and the tx_hash of a Base USDC transfer from payer_wallet to seller_wallet of at least minimum_amount_usdc/u,
      },
      {
        does: 'retry the claim with the tx_hash of a transfer that meets the intent',
        before: saleTransfer(500_000n),
        tool: 'buy', args: ctx => claimArgs(ctx, TX_TWO),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.artifact, 'the delivered artifact') },
      },
    ],
  })),
  {
    name: 'buy: a recorded payment retried with a bad signature, then another transaction',
    doors: ['key', 'hosted'],
    steps: [
      firstBuyChallenge,
      openIntentStep(CLAIM_PROMISE),
      {
        does: 'pay and claim before finality',
        before: saleTransfer(500_000n, BUYER_WALLET, notYetFinal()),
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.status, 'payment_pending') },
        promises: SAME_CLAIM_AFTER_FINALITY,
      },
      {
        does: 'retry the same claim, but the signature now comes from another wallet',
        before: async () => { harnessState.signerWallet = STRANGER },
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => {
          expectRefusal(answer, 'payment_required', 402)
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: /already recorded[\s\S]*Sign the exact purchase intent challenge with payer_wallet[\s\S]*same intent_id and tx_hash/u,
      },
      {
        does: 'sign with payer_wallet and retry the claim with the same intent_id and tx_hash',
        before: async () => { harnessState.signerWallet = BUYER_WALLET },
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.status, 'payment_pending') },
      },
      {
        does: 'retry the recorded claim with another transaction',
        tool: 'buy', args: ctx => claimArgs(ctx, TX_TWO),
        expect: answer => {
          expectRefusal(answer, 'conflict', 409)
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: /original tx_hash/u,
      },
      {
        does: 'reopen the intent with payer_wallet while the payment is recorded',
        tool: 'buy', args: () => ({ id: 1, payer_wallet: BUYER_WALLET }),
        expect: answer => {
          expectRefusal(answer, 'conflict', 409)
          assert.equal(answer.reply.do_not_pay_again, true)
        },
        promises: /call buy again with the same id, intent_id, tx_hash, and payer_signature/u,
      },
      {
        does: 'call buy again with the original claim after finality',
        before: async () => setChain({ finalityArrivesAt: final() }),
        tool: 'buy', args: ctx => claimArgs(ctx),
        expect: answer => { expectSuccess(answer); assert.equal(answer.reply.artifact, 'the delivered artifact') },
      },
    ],
  },
  ...([
    ['no bearer', async () => null, {}],
    ['an unknown bearer', async () => 'not-a-market-pass', {}],
    ['a truncated pass', async () => `1f3ea_at_${'cd'.repeat(10)}`, {}],
    ['a truncated pass and an extra argument', async () => `1f3ea_at_${'cd'.repeat(10)}`, { surprise: 1 }],
    ['a malformed pass', async () => `1f3ea_at_${'ZZ'.repeat(32)}`, {}],
    ['an expired pass', async () => issuePass(2, true), {}],
  ] as const).map(([what, bearer, extra]): Walk => ({
    name: `hosted sign-in: ${what}`,
    doors: ['hosted'],
    setup: async ctx => { ctx.bearer = await bearer() },
    steps: [
      {
        does: `read me with ${what}`,
        tool: 'me', args: () => ({ ...extra }),
        expect: answer => expectHostedSignIn(answer),
        promises: HOSTED_SIGN_IN,
      },
      {
        does: "follow the chat app's 1F3EA sign-in, then retry",
        before: signIn,
        tool: 'me', args: () => ({}),
        expect: answer => { expectSuccess(answer); assert.match(JSON.stringify(answer.reply), /buyer-two/u) },
      },
    ],
  })),
  {
    name: 'hosted sign-in: a permanent merchant key gets the private-page reply',
    doors: ['hosted'],
    setup: async ctx => { ctx.bearer = BUYER_SECRET },
    steps: [
      {
        does: 'read me with a permanent merchant key on the hosted door',
        tool: 'me', args: () => ({}),
        expect: answer => {
          expectRefusal(answer, 'auth_required')
          assert.equal(answer.reply.error,
            'A permanent merchant key is not accepted by the hosted connector. ' +
            'Enter it only on the private 1F3EA sign-in page opened by the hosted client.')
        },
        promises: HOSTED_SIGN_IN,
      },
      {
        does: "follow the chat app's 1F3EA sign-in, then retry",
        before: signIn,
        tool: 'me', args: () => ({}),
        expect: answer => expectSuccess(answer),
      },
    ],
  },
  ...([
    ['no key', null],
    ['a bad key', `1f3ea_sk_${'00'.repeat(24)}`],
  ] as const).map(([what, bearer]): Walk => ({
    name: `key door sign-in: ${what}`,
    doors: ['key'],
    setup: async ctx => { ctx.bearer = bearer },
    steps: [
      {
        does: `read me with ${what}`,
        tool: 'me', args: () => ({}),
        expect: answer => expectRefusal(answer, 'auth_required', 401),
        promises: /saved key only in the Authorization header/u,
      },
      {
        does: 'retry with the saved key in the Authorization header',
        before: signIn,
        tool: 'me', args: () => ({}),
        expect: answer => { expectSuccess(answer); assert.match(JSON.stringify(answer.reply), /buyer-two/u) },
      },
    ],
  })),
]

test('every connector answer on the paid and sign-in paths can be followed to the state it promises', async t => {
  const app = await startMarketPostgresHarness(t)
  for (const walk of WALKS) {
    for (const door of walk.doors) {
      await t.test(`${walk.name} [${door === 'key' ? '/mcp' : '/mcp/connect'}]`, async () => {
        await resetAndSeed()
        const ctx: WalkContext = { app, door, bearer: null, answers: [] }
        await signIn(ctx)
        await walk.setup?.(ctx)
        for (const [index, step] of walk.steps.entries()) {
          const label = `step ${index + 1} (${step.does})`
          await step.before?.(ctx)
          const answer = await callTool(ctx, step.tool, step.args(ctx))
          ctx.answers.push(answer)
          holdToTheFourRules(answer, label)
          await step.expect(answer, ctx)
          if (step.promises) {
            assert.match(nextStepOf(answer.reply), step.promises,
              `${label}: the reply's next step should say ${step.promises}; it said: ${nextStepOf(answer.reply)}`)
          }
        }
      })
    }
  }
})
