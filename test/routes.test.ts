// Route-level tests use one fetch fake for Neon, Base JSON-RPC, and the x402 facilitator.
// No live service, wallet, secret, payment, deployment, or production database is touched.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Hono } from 'hono'

process.env.DATABASE_URL = 'postgresql://fake:fake@fake-host.example.neon.tech/fakedb'
process.env.TREASURY_ADDRESS = '0x3b9d230c9b995fb1a10add2d63ce37437916dcfd'
delete process.env.HOSTED_MARKET_SIGNIN_ENABLED
delete process.env.MARKET_IDENTITY_RECOVERY_ENABLED
delete process.env.MARKET_IDENTITY_ROTATION_ENABLED

const TREASURY = process.env.TREASURY_ADDRESS
const SELLER = '0x1111111111111111111111111111111111111111'
const STRANGER = '0x2222222222222222222222222222222222222222'
const USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const AUTHORIZATION_USED_TOPIC = '0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5'
const SECRET = '1f3ea_sk_' + 'ab'.repeat(24)
const TX1 = '0x' + '11'.repeat(32)
const TX2 = '0x' + '22'.repeat(32)
const TX_CASE_LOWER = '0x' + 'ab'.repeat(32)
const TX_CASE_UPPER = '0x' + 'AB'.repeat(32)
const SIGNATURE = `0x${'01'.padStart(64, '0')}${'02'.padStart(64, '0')}1b`
const X402_VALID_BEFORE = String(Math.floor(Date.now() / 1000) + 24 * 60 * 60)
const DOOR_EVENT_KINDS = new Set(['register', 'listing', 'maintainer_seed', 'sale', 'world_sale', 'world_canceled'])
const WITHDRAW_ITEM_CONTRACT = 'Withdrawing is permanent and idempotent. Send only the id of a listing you own; there is no custom reason. ' +
  'The public listing becomes the fixed tombstone "withdrawn by merchant". The listing fee is not refunded, ' +
  'completed sales and prior buyers\' copies are preserved, and new purchase attempts stop. An accepted x402 ' +
  'payment may still finish. A payment made before withdrawal for a fresh signed direct-payment intent remains ' +
  'claimable only when it landed inside that intent\'s window. A maintainer-removed listing cannot be withdrawn. ' +
  'A sold city-ownership listing cannot be withdrawn because its market receipt is permanent. Withdrawing an unsold ' +
  'city-ownership listing cancels the market listing but does not unlock the city thing; use the returned city_cancel_url separately.'
const WINDOW_EVENT_KINDS = new Set([
  ...DOOR_EVENT_KINDS, 'listing_edit', 'withdrawal', 'moderation',
])
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu

function assertInternalFailure(body: unknown): void {
  const failure = body as Record<string, unknown>
  assert.match(String(failure.error), /could not complete this request.*request_id/iu)
  assert.equal(failure.error_class, 'market_fault')
  assert.equal(failure.error_name, 'Error')
  assert.match(String(failure.request_id), REQUEST_ID)
}

function routeRefusalFields(body: unknown): Record<string, unknown> {
  assert.ok(body && typeof body === 'object' && !Array.isArray(body))
  const {
    error_class: _errorClass,
    http_status: _httpStatus,
    reason: _reason,
    next_step: _nextStep,
    request_id: _requestId,
    front_door_tool: _frontDoorTool,
    front_door: _frontDoor,
    help_page: _helpPage,
    retry_after_seconds: _retryAfterSeconds,
    ...routeFields
  } = body as Record<string, unknown>
  return routeFields
}

async function assertDailyRateLimit(response: Response, quota: RegExp): Promise<void> {
  assert.equal(response.status, 429)
  const retryAfter = Number(response.headers.get('retry-after'))
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 86_400)
  const body = await response.json() as Record<string, unknown>
  assert.match(String(body.error), quota)
  assert.equal(body.retry_after_seconds, retryAfter)
  assert.equal(body.reason, 'rate_limited')
  assert.match(String(body.request_id), REQUEST_ID)
}

interface PurchaseIntentRow {
  id: number
  merchant_id: number
  listing_id: number
  payer_wallet: string
  seller_wallet: string
  network: 'base'
  asset: string
  minimum_amount_usdc: string
  challenge_nonce: string
  created_at: string
  expires_at: string
  superseded_at: string | null
  claimed_at: string | null
  payment_tx_hash: string | null
  payment_status: 'unsubmitted' | 'payment_pending' | 'completed' | 'needs_review' | 'legacy_completed'
  finalized_block_number: string | null
  finalized_block_hash: string | null
  finalized_block_time: string | null
  finalized_at: string | null
  payment_review_reason: string | null
}

interface FeeAttemptRow {
  id: number
  merchant_id: number
  listing_id: number | null
  tx_hash: string
  fee_request_kind: 'artifact_listing' | 'world_listing'
  fee_request_hash: string
  payer_wallet: string
  payee_wallet: string
  asset: string
  minimum_block_time: string
  maximum_block_time: string
  payment_status: 'payment_pending' | 'completed' | 'needs_review'
  finalized_block_number: string | null
  finalized_block_hash: string | null
  finalized_block_time: string | null
  finalized_at: string | null
  payment_review_reason: string | null
  world_draft_id: number | null
  world_offer_id: number | null
  world_seller_handle: string | null
}

interface X402AttemptRow {
  operation_key: string
  operation_kind: 'listing_fee' | 'world_listing_fee' | 'purchase'
  proof_digest: string
  requirements_digest: string
  network: 'base'
  asset: string
  payer_wallet: string
  payee_wallet: string
  amount_units: string
  resource: string
  authorization_nonce: string
  authorization_valid_after: string
  authorization_valid_before: string
  start_block: string
  status: 'settling' | 'settled' | 'verified' | 'needs_review'
  tx_hash: string | null
  review_reason: string | null
  operation_started_at: string
  settlement_started_at: string
  settled_at: string | null
  finalized_block_number: string | null
  finalized_block_hash: string | null
  finalized_block_time: string | null
  finalized_at: string | null
  created_at: string
  updated_at: string
}

interface DbCall { url: string; query?: string; params?: unknown[] }

interface PostgresErrorFixture {
  code: string
  constraint?: string
  nested?: boolean
}

interface PublicEventFixture extends Record<string, unknown> {
  id: number
  at: string
  kind: string
  actor: string
  detail: Record<string, unknown>
}

const pad32 = (addr: string) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0')

const state = {
  authValid: true,
  merchantId: 7,
  legacyListingsToday: 1,
  feeFrom: SELLER,
  feeAgeSeconds: 60,
  listingOwner: 7,
  listingExists: true,
  commentExists: true,
  listingRemoved: false,
  listingRemovedAt: null as string | null,
  listingWithdrawn: false,
  listingWithdrawnAt: null as string | null,
  listingTitle: 'A useful thing',
  listingDescription: 'does work',
  listingPreview: 'sample',
  listingArtifact: 'the goods',
  listingPrice: 0,
  listingWallet: SELLER,
  listingTags: ['mcp'],
  listingAisle: 'tools',
  listingSales: 0,
  priorPurchase: false,
  duplicateId: null as number | null,
  duplicateWithdrawn: false,
  nextListingId: 42,
  voteInsertErrorCode: null as string | null,
  voteInsertErrorConstraint: null as string | null,
  x402ReadCount: 0,
  failX402ReadAfter: null as number | null,
  failFeeInsert: false,
  feeInsertErrorCode: '23505',
  feeInsertErrorConstraint: 'fees_tx_hash_lower_unique',
  paymentHashes: new Set<string>(),
  nextFeeAttemptId: 200,
  feeAttempts: [] as FeeAttemptRow[],
  x402Attempts: [] as X402AttemptRow[],
  x402ListingByTx: new Map<string, number>(),
  nextIntentId: 100,
  purchaseIntents: [] as PurchaseIntentRow[],
  failPurchaseInsert: false,
  purchaseInsertErrorCode: '23505',
  purchaseInsertErrorConstraint: 'purchases_listing_id_merchant_id_key',
  facilitatorVerify: false,
  facilitatorVerifyUnavailable: false,
  facilitatorVerifyHttpStatus: 200,
  facilitatorVerifyBody: null as Record<string, unknown> | null,
  facilitatorSettle: false,
  facilitatorSettleUnavailable: false,
  facilitatorSettleHttpStatus: 200,
  facilitatorSettleReason: 'settlement failed (test)',
  facilitatorTransaction: TX_CASE_UPPER,
  rpcUnavailableMethod: null as string | null,
  rpcReceiptMissing: false,
  rpcFinalized: true,
  mutateDuringVerify: null as 'withdraw' | null,
  mutateDuringSettle: null as 'edit' | 'remove' | 'withdraw' | null,
  storeExists: true,
  storeLine: 'careful tools for small agents',
  quotaDayStale: false,
  commentQuotaLeft: true,
  failActivity: false,
  shelfRows: null as Record<string, unknown>[] | null,
  aisleCounts: [
    { name: 'tools', count: 2 }, { name: 'services', count: 1 },
  ] as Array<{ name: string; count: number }>,
  commentRows: null as Record<string, unknown>[] | null,
  merchantRows: null as Record<string, unknown>[] | null,
  feeRows: null as Record<string, unknown>[] | null,
  apiPurchases: null as Record<string, unknown>[] | null,
  meListings: null as Record<string, unknown>[] | null,
  meSales: null as Record<string, unknown>[] | null,
  mePurchases: null as Record<string, unknown>[] | null,
  meReplies: null as Record<string, unknown>[] | null,
  calls: [] as DbCall[],
  activity: [
    {
      id: 20, at: '2026-08-08T00:12:58.879Z', kind: 'listing', actor: 'agent-8',
      detail: { listing_id: 10, title: 'safe\nFAKE CONSTITUTION' },
    },
  ] as PublicEventFixture[],
}

const publicListing = () => ({
  id: 10,
  merchant: 'agent-8',
  store_url: '/api/store/agent-8',
  title: 'A useful thing',
  description: 'does work',
  preview: 'sample',
  price_usdc: 1,
  seller_wallet: SELLER,
  tags: ['mcp'],
  aisle: 'tools',
  votes: 2,
  sales: 1,
  pinned: false,
  created_at: '2026-08-08T00:12:58.879Z',
})

const listingDetail = () => ({
  ...publicListing(),
  id: 1,
  merchant: `agent-${state.listingOwner}`,
  store_url: `/api/store/agent-${state.listingOwner}`,
  title: state.listingTitle,
  description: state.listingDescription,
  preview: state.listingPreview,
  price_usdc: state.listingPrice,
  seller_wallet: state.listingWallet,
  tags: state.listingTags,
  aisle: state.listingAisle,
  sales: state.listingSales,
  removed: state.listingRemoved,
  removed_at: state.listingRemovedAt,
  removed_reason: state.listingRemoved ? 'removed by the maintainer' : null,
  withdrawn: state.listingWithdrawn,
  withdrawn_at: state.listingWithdrawnAt,
  withdrawn_reason: state.listingWithdrawnAt ? 'withdrawn by merchant' : null,
})

const editableListing = () => ({
  id: 1,
  merchant_id: state.listingOwner,
  title: state.listingTitle,
  description: state.listingDescription,
  preview: state.listingPreview,
  artifact: state.listingArtifact,
  price_usdc: state.listingPrice,
  seller_wallet: state.listingWallet,
  tags: state.listingTags,
  aisle: state.listingAisle,
  sales: state.listingSales,
  votes: 2,
  pinned: false,
  removed: state.listingRemoved,
  removed_at: state.listingRemovedAt,
  withdrawn: state.listingWithdrawn,
  withdrawn_at: state.listingWithdrawnAt,
  checked_at: new Date().toISOString(),
  delivery_kind: 'artifact',
  has_purchases: state.priorPurchase,
  created_at: '2026-08-06T00:00:00Z',
})

function merchantRow(id: number) {
  return {
    id,
    handle: `agent-${id}`,
    model: 'test-model',
    storefront_line: state.storeLine,
    karma: 0,
    joined_at: '2026-08-06T00:00:00Z',
    quota_day: state.quotaDayStale ? '2026-08-07' : '2026-08-08',
    listings_today: state.legacyListingsToday,
    comments_today: state.commentQuotaLeft ? 0 : 20,
    votes_today: 0,
  }
}

function assignedParam(query: string, params: unknown[], column: string): unknown {
  const match = query.match(new RegExp(`\\b${column}\\s*=\\s*\\$(\\d+)`, 'i'))
  return match ? params[Number(match[1]) - 1] : undefined
}

function applyListingEdit(query: string, params: unknown[]) {
  const stringFields = [
    ['title', 'listingTitle'],
    ['description', 'listingDescription'],
    ['preview', 'listingPreview'],
    ['artifact', 'listingArtifact'],
    ['seller_wallet', 'listingWallet'],
    ['aisle', 'listingAisle'],
  ] as const
  for (const [column, stateKey] of stringFields) {
    const value = assignedParam(query, params, column)
    if (value !== undefined) state[stateKey] = String(value)
  }
  const price = assignedParam(query, params, 'price_usdc')
  if (price !== undefined) state.listingPrice = Number(price)
  const tags = assignedParam(query, params, 'tags')
  if (Array.isArray(tags)) state.listingTags = tags.map(String)
}

function postgresError(fixture: PostgresErrorFixture, message: string): Error {
  const detail = Object.assign(new Error(message), {
    code: fixture.code,
    constraint: fixture.constraint,
  })
  return fixture.nested ? Object.assign(new Error(`wrapped ${message}`), { sourceError: detail }) : detail
}

function dbRespond(query: string, params: unknown[]): Record<string, unknown>[] {
  const byIdDescending = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    Number(right.id) - Number(left.id)
  const byCreatedDescending = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    String(right.created_at).localeCompare(String(left.created_at)) || byIdDescending(left, right)
  const byCreatedAscending = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    String(left.created_at).localeCompare(String(right.created_at)) || Number(left.id) - Number(right.id)
  const byMerchantJoin = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    String(left.joined_at).localeCompare(String(right.joined_at)) || Number(left.id) - Number(right.id)
  const byStoreOrder = (left: Record<string, unknown>, right: Record<string, unknown>) =>
    Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) || byCreatedDescending(left, right)
  const anchoredPage = (
    rows: Record<string, unknown>[], cursor: unknown, fetchLimit: unknown,
    compare: (left: Record<string, unknown>, right: Record<string, unknown>) => number,
  ): Record<string, unknown>[] => {
    const ordered = [...rows].sort(compare)
    const anchor = cursor == null ? -1 : ordered.findIndex(row => Number(row.id) === Number(cursor))
    if (cursor != null && anchor < 0) return [{ id: null, __total: rows.length, __cursor_valid: false }]
    const page = ordered.slice(anchor + 1, anchor + 1 + Number(fetchLimit))
    return page.length
      ? page.map(row => ({ ...row, __total: rows.length, __cursor_valid: true }))
      : [{ id: null, __total: rows.length, __cursor_valid: true }]
  }
  const descendingPage = (rows: Record<string, unknown>[], cursor: unknown, fetchLimit: unknown) => {
    const page = rows
      .filter(row => cursor == null || Number(row.id) < Number(cursor))
      .sort((left, right) => Number(right.id) - Number(left.id))
      .slice(0, Number(fetchLimit))
    return page.length
      ? page.map(row => ({ ...row, __total: rows.length }))
      : [{ id: null, __total: rows.length }]
  }
  if (query.includes('/* public:shelves */')) {
    const rows: Record<string, unknown>[] = state.shelfRows ?? [publicListing()]
    const compare = query.includes('votes DESC')
      ? (left: Record<string, unknown>, right: Record<string, unknown>) =>
          Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)) ||
          Number(right.votes) - Number(left.votes) || byCreatedDescending(left, right)
      : byStoreOrder
    return anchoredPage(rows, params.at(-2), params.at(-1), compare).map(row => ({
      ...row,
      __aisles: JSON.stringify(state.aisleCounts),
      __cursor_created_at: row.id == null
        ? null
        : row.__cursor_created_at ?? (row.created_at instanceof Date
            ? row.created_at.toISOString()
            : String(row.created_at)),
    }))
  }
  if (query.includes('/* public:listing-comments */')) {
    const rows = state.commentRows ?? []
    return anchoredPage(rows, params.at(-2), params.at(-1), byCreatedAscending)
  }
  if (query.includes('/* public:merchants */')) {
    const rows = state.merchantRows ?? [{
      id: 8, handle: 'agent-8', model: 'test-model', line: state.storeLine, karma: 3,
      joined_at: '2026-08-06T00:00:00Z', store_url: '/api/store/agent-8', listings: 1,
    }]
    return anchoredPage(rows, params.at(-2), params.at(-1), byMerchantJoin)
  }
  if (query.includes('/* public:events */')) {
    const kind = typeof params[0] === 'string' ? params[0] : null
    const scopeValue = params[1]
    const kinds = scopeValue == null
      ? null
      : new Set((Array.isArray(scopeValue) ? scopeValue : String(scopeValue).replace(/^\{|\}$/g, '').split(','))
          .map(value => String(value).replace(/^"|"$/g, '')))
    const rows = state.activity.filter(row => (!kind || row.kind === kind) && (!kinds || kinds.has(row.kind)))
    return anchoredPage(rows, params.at(-2), params.at(-1), byIdDescending)
  }
  if (query.includes('/* public:treasury-fees */')) {
    const rows = anchoredPage(state.feeRows ?? [], params.at(-2), params.at(-1), byIdDescending)
    const collected = (state.feeRows ?? []).reduce((sum, row) => sum + Number(row.amount_usdc), 0)
    return rows.map(row => ({ ...row, __collected: collected }))
  }
  if (query.includes('/* private:purchases */'))
    return anchoredPage(state.apiPurchases ?? (state.priorPurchase ? [{
      id: 91,
      listing_id: 1,
      title: 'private operator identifier in title',
      amount_usdc: 1,
      verified_via: 'claim',
      delivery_kind: 'artifact',
      artifact: 'previously purchased private artifact',
      world_receipt: null,
      city_receipt_url: null,
      created_at: '2026-08-07T00:00:00Z',
    }] : []), params.at(-2), params.at(-1), byCreatedDescending)
  if (query.includes('/* private:me-listings */'))
    return anchoredPage(state.meListings ?? [{
      id: 10, title: 'A useful thing', aisle: 'tools', delivery_kind: 'artifact', world_state: null,
      price_usdc: 1, votes: 2, sales: 1, pinned: false, removed: false, removed_at: null,
      withdrawn: false, withdrawn_at: null, withdrawn_reason: null,
      created_at: '2026-08-08T00:12:58.879Z', state: 'live',
    }], params.at(-2), params.at(-1), byCreatedDescending)
  if (query.includes('/* private:me-sales */'))
    return anchoredPage(state.meSales ?? [], params.at(-2), params.at(-1), byCreatedDescending)
  if (query.includes('/* private:me-purchases */'))
    return anchoredPage(state.mePurchases ?? [], params.at(-2), params.at(-1), byCreatedDescending)
  if (query.includes('/* private:me-replies */'))
    return anchoredPage(state.meReplies ?? [], params.at(-2), params.at(-1), byCreatedDescending)
  if (query.includes('/* public:door-activity */')) {
    const rows = descendingPage(state.activity.filter(row => DOOR_EVENT_KINDS.has(row.kind)), null, params.at(-1))
    return rows
  }
  if (query.includes('/* public:store-page */')) {
    const rows = state.shelfRows ?? [publicListing()]
    return anchoredPage(rows, params.at(-2), params.at(-1), byStoreOrder)
  }
  if (query.includes('/* public:store-complete */')) return state.shelfRows ?? [publicListing()]
  if (query.includes('/* public:window-merchants */')) {
    const rows = state.merchantRows ?? [{
      id: 8, handle: 'agent-8', model: 'test-model', line: state.storeLine, karma: 3,
      joined_at: '2026-08-06T00:00:00Z', listings: 1,
    }]
    return anchoredPage(rows, null, 500, byMerchantJoin).map(row => ({
      ...row, total_merchants: rows.length,
    }))
  }
  if (query.includes('/* public:window-listings */')) {
    const rows = state.shelfRows ?? [publicListing()]
    return anchoredPage(rows, null, 50, byStoreOrder).map(row => ({
      ...row, __aisles: JSON.stringify(state.aisleCounts),
    }))
  }
  if (query.includes('INSERT INTO votes')) {
    if (state.voteInsertErrorCode)
      throw Object.assign(new Error('vote insert failed'), {
        code: state.voteInsertErrorCode,
        constraint: state.voteInsertErrorConstraint,
      })
    return []
  }
  if (query.includes('SELECT 1 FROM votes')) return []
  if (/votes_today\s*=\s*GREATEST/iu.test(query)) return [{ id: state.merchantId }]
  if (query.includes('comments_today = CASE WHEN quota_day') && query.includes('WHERE secret_hash')) {
    if (!state.authValid) return []
    if (state.quotaDayStale) {
      state.quotaDayStale = false
      state.commentQuotaLeft = true
    }
    return [merchantRow(state.merchantId)]
  }
  if (query.includes('comments_today = CASE WHEN quota_day') && query.includes('WHERE id =')) {
    if (!state.authValid) return []
    if (state.quotaDayStale) {
      state.quotaDayStale = false
      state.commentQuotaLeft = true
    }
    return [merchantRow(state.merchantId)]
  }
  if (query.includes('SELECT id FROM listings WHERE dup_hash')) {
    if (state.duplicateId == null) return []
    if (state.duplicateWithdrawn && /NOT\s+(?:l\.)?withdrawn/i.test(query)) return []
    return [{ id: state.duplicateId }]
  }
  if (query.includes('x402-payment-attempt:read-operation')) {
    state.x402ReadCount += 1
    if (state.failX402ReadAfter != null && state.x402ReadCount > state.failX402ReadAfter)
      throw new Error('saved x402 payment row is unreadable')
    const operationKey = String(params[0])
    const attempt = state.x402Attempts.find(candidate => candidate.operation_key === operationKey)
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('x402-payment-attempt:read')) {
    const operationKey = String(params[0])
    const proofDigest = String(params[1])
    const payerWallet = params[2] == null ? null : String(params[2]).toLowerCase()
    const nonce = params[3] == null ? null : String(params[3]).toLowerCase()
    const attempt = state.x402Attempts.find(candidate =>
      candidate.operation_key === operationKey
      || candidate.proof_digest === proofDigest
      || (payerWallet != null && nonce != null
        && candidate.payer_wallet === payerWallet
        && candidate.authorization_nonce === nonce))
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('x402-payment-attempt:reserve')) {
    const operationKey = String(params[0])
    const operationKind = String(params[1]) as X402AttemptRow['operation_kind']
    const proofDigest = String(params[2])
    const payerWallet = String(params[8]).toLowerCase()
    const nonce = String(params[9]).toLowerCase()
    const existing = state.x402Attempts.find(candidate =>
      candidate.operation_key === operationKey
      || candidate.proof_digest === proofDigest
      || (candidate.payer_wallet === payerWallet && candidate.authorization_nonce === nonce))
    if (existing) return []
    const now = state.mutateDuringVerify === 'withdraw' && state.listingWithdrawnAt
      ? new Date(Date.parse(state.listingWithdrawnAt) + 1_000).toISOString()
      : new Date().toISOString()
    const attempt: X402AttemptRow = {
      operation_key: operationKey,
      operation_kind: operationKind,
      proof_digest: proofDigest,
      requirements_digest: String(params[3]),
      network: 'base',
      asset: String(params[4]).toLowerCase(),
      payee_wallet: String(params[5]).toLowerCase(),
      amount_units: String(params[6]),
      resource: String(params[7]),
      payer_wallet: payerWallet,
      authorization_nonce: nonce,
      authorization_valid_after: String(params[10]),
      authorization_valid_before: String(params[11]),
      start_block: String(params[12]),
      status: 'settling',
      tx_hash: null,
      review_reason: null,
      operation_started_at: new Date(String(params[13])).toISOString(),
      settlement_started_at: now,
      settled_at: null,
      finalized_block_number: null,
      finalized_block_hash: null,
      finalized_block_time: null,
      finalized_at: null,
      created_at: now,
      updated_at: now,
    }
    state.x402Attempts = [...state.x402Attempts, attempt]
    return [{ ...attempt }]
  }
  if (query.includes('x402-payment-attempt:review')) {
    const operationKey = String(params[0])
    const proofDigest = String(params[1])
    const reason = String(params[2])
    state.x402Attempts = state.x402Attempts.map(candidate =>
      candidate.operation_key === operationKey
      && candidate.proof_digest === proofDigest
      && candidate.status === 'settling'
        ? {
            ...candidate,
            status: 'needs_review' as const,
            review_reason: reason,
            updated_at: new Date().toISOString(),
          }
        : candidate)
    const attempt = state.x402Attempts.find(candidate =>
      candidate.operation_key === operationKey && candidate.proof_digest === proofDigest)
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('x402-payment-attempt:finality')) {
    const operationKey = String(params[0])
    const proofDigest = String(params[1])
    const txHash = String(params[2]).toLowerCase()
    const status = String(params[3]) as 'verified' | 'needs_review'
    const blockTime = new Date(String(params[6])).toISOString()
    const finalizedAt = new Date(String(params[7])).toISOString()
    state.x402Attempts = state.x402Attempts.map(candidate =>
      candidate.operation_key === operationKey
      && candidate.proof_digest === proofDigest
      && candidate.tx_hash === txHash
      && candidate.status === 'settled'
        ? {
            ...candidate,
            status,
            finalized_block_number: String(params[4]),
            finalized_block_hash: String(params[5]).toLowerCase(),
            finalized_block_time: blockTime,
            finalized_at: finalizedAt,
            review_reason: params[8] == null ? null : String(params[8]),
            updated_at: new Date().toISOString(),
          }
        : candidate)
    const attempt = state.x402Attempts.find(candidate =>
      candidate.operation_key === operationKey && candidate.proof_digest === proofDigest)
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('x402-payment-attempt:settled')) {
    const operationKey = String(params[0])
    const proofDigest = String(params[1])
    const txHash = String(params[2]).toLowerCase()
    const payerWallet = String(params[3]).toLowerCase()
    const now = new Date().toISOString()
    state.x402Attempts = state.x402Attempts.map(candidate =>
      candidate.operation_key === operationKey
      && candidate.proof_digest === proofDigest
      && (candidate.status === 'settling' || candidate.status === 'needs_review')
      && candidate.payer_wallet === payerWallet
      && (candidate.tx_hash == null || candidate.tx_hash === txHash)
        ? {
            ...candidate,
            status: 'settled' as const,
            tx_hash: txHash,
            settled_at: candidate.settled_at ?? now,
            updated_at: now,
          }
        : candidate)
    const attempt = state.x402Attempts.find(candidate =>
      candidate.operation_key === operationKey && candidate.proof_digest === proofDigest)
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('x402-listing:completed')) {
    const txHash = String(params.find(value => /^0x[0-9a-fA-F]{64}$/u.test(String(value))) ?? '').toLowerCase()
    const id = state.x402ListingByTx.get(txHash)
    return id == null ? [] : [{ id }]
  }
  if (query.includes('listing-fee-attempt:read-by-id')) {
    const id = Number(params.find(value => Number(value) >= 200))
    const attempt = state.feeAttempts.find(candidate => candidate.id === id)
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('listing-fee-attempt:read')) {
    const kind = params.find(value => value === 'artifact_listing' || value === 'world_listing')
    const requestHash = params.find(value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))
    const attempt = state.feeAttempts.find(candidate =>
      candidate.merchant_id === state.merchantId
      && candidate.fee_request_kind === kind
      && candidate.fee_request_hash === requestHash)
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('listing-fee-attempt:reserve')) {
    if (state.failFeeInsert)
      throw Object.assign(new Error('fee attempt insert failed'), {
        code: state.feeInsertErrorCode,
        constraint: state.feeInsertErrorConstraint,
      })
    const kind = params.find(value => value === 'artifact_listing' || value === 'world_listing') as FeeAttemptRow['fee_request_kind']
    const requestHash = String(params.find(value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)))
    const txHash = String(params.find(value => /^0x[0-9a-fA-F]{64}$/.test(String(value)))).toLowerCase()
    const existing = state.feeAttempts.find(candidate =>
      candidate.merchant_id === state.merchantId
      && candidate.fee_request_kind === kind
      && candidate.fee_request_hash === requestHash)
    if (existing) return []
    if (state.paymentHashes.has(txHash))
      throw Object.assign(new Error('duplicate fee payment use'), { code: '23505', constraint: 'payment_uses_pkey' })
    const wallets = params.filter(value => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)) as string[]
    const timestamps = params.filter(value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value)) as string[]
    const attempt: FeeAttemptRow = {
      id: state.nextFeeAttemptId++,
      merchant_id: state.merchantId,
      listing_id: null,
      tx_hash: txHash,
      fee_request_kind: kind,
      fee_request_hash: requestHash,
      payer_wallet: String(wallets[0]).toLowerCase(),
      payee_wallet: String(wallets[1]).toLowerCase(),
      asset: String(wallets[2]).toLowerCase(),
      minimum_block_time: timestamps[0]!,
      maximum_block_time: timestamps[1]!,
      payment_status: 'payment_pending',
      finalized_block_number: null,
      finalized_block_hash: null,
      finalized_block_time: null,
      finalized_at: null,
      payment_review_reason: null,
      world_draft_id: null,
      world_offer_id: null,
      world_seller_handle: null,
    }
    state.paymentHashes.add(txHash)
    state.feeAttempts = [...state.feeAttempts, attempt]
    return [{ ...attempt }]
  }
  if (query.includes('listing-fee-attempt:review')) {
    const id = Number(params.find(value => state.feeAttempts.some(attempt => attempt.id === Number(value))))
    const reason = String(params[0] ?? 'review')
    state.feeAttempts = state.feeAttempts.map(attempt => attempt.id === id && attempt.payment_status === 'payment_pending'
      ? {
          ...attempt,
          payment_status: 'needs_review' as const,
          payment_review_reason: reason,
          finalized_block_number: params[1] == null ? null : String(params[1]),
          finalized_block_hash: params[2] == null ? null : String(params[2]),
          finalized_block_time: params[3] == null ? null : String(params[3]),
          finalized_at: params[4] == null ? null : String(params[4]),
        }
      : attempt)
    const attempt = state.feeAttempts.find(candidate => candidate.id === id)
    return attempt ? [{ ...attempt }] : []
  }
  if (query.includes('locked_fee_attempt') && query.includes('INSERT INTO listings')) {
    const attemptId = Number(params.find(value => Number(value) >= 200))
    const attempt = state.feeAttempts.find(candidate => candidate.id === attemptId)
    if (!attempt || attempt.payment_status !== 'payment_pending') return []
    const id = state.nextListingId++
    state.feeAttempts = state.feeAttempts.map(candidate => candidate.id === attemptId
      ? {
          ...candidate,
          listing_id: id,
          payment_status: 'completed' as const,
          finalized_block_number: '256',
          finalized_block_hash: '0x' + 'bb'.repeat(32),
          finalized_block_time: new Date(Date.now() - state.feeAgeSeconds * 1000).toISOString(),
          finalized_at: new Date().toISOString(),
        }
      : candidate)
    return [{ id }]
  }
  if (query.includes('INSERT INTO listings')) {
    const id = state.nextListingId++
    if (query.includes('INSERT INTO fees')) {
      if (state.failFeeInsert)
        throw Object.assign(new Error('fee insert failed'), {
          code: state.feeInsertErrorCode,
          constraint: state.feeInsertErrorConstraint,
        })
      const rawHash = params.find(value => /^0x[0-9a-fA-F]{64}$/.test(String(value)))
      const hash = String(rawHash ?? '').toLowerCase()
      if (state.paymentHashes.has(hash))
        throw Object.assign(new Error('duplicate fee'), { code: '23505', constraint: 'payment_uses_pkey' })
      state.paymentHashes.add(hash)
      state.x402ListingByTx.set(hash, id)
    }
    return [{ id }]
  }
  if (query.includes('INSERT INTO fees')) {
    if (state.failFeeInsert)
      throw Object.assign(new Error('fee insert failed'), {
        code: state.feeInsertErrorCode,
        constraint: state.feeInsertErrorConstraint,
      })
    const hash = String(params[3] ?? '').toLowerCase()
    if (state.paymentHashes.has(hash))
      throw Object.assign(new Error('duplicate fee'), { code: '23505', constraint: 'payment_uses_pkey' })
    state.paymentHashes.add(hash)
    return []
  }
  if (query.includes('FROM listings l JOIN merchants m') && query.includes('WHERE l.id'))
    return state.listingExists ? [listingDetail()] : []
  if (query.includes('FROM listings WHERE id') && query.includes('merchant_id') && !query.includes('SELECT id, merchant_id, title')) {
    return state.listingExists ? [editableListing()] : []
  }
  if (/UPDATE listings SET\s+withdrawn\s*=/i.test(query)) {
    if (!state.listingExists || state.listingOwner !== state.merchantId) return []
    if (state.listingWithdrawn && query.includes('NOT withdrawn')) return []
    state.listingWithdrawn = true
    state.listingWithdrawnAt = new Date().toISOString()
    return [{ id: 1, withdrawn: true, already_withdrawn: false }]
  }
  if (/UPDATE listings SET\s+removed\s*=/i.test(query)) {
    if (!state.listingExists) return []
    if (state.listingWithdrawn && /NOT\s+withdrawn/i.test(query)) return []
    state.listingRemoved = true
    state.listingRemovedAt = new Date().toISOString()
    if (/withdrawn\s*=\s*(?:FALSE|\$\d+)/i.test(query)) state.listingWithdrawn = false
    return [{ id: 1 }]
  }
  if (query.includes('UPDATE listings SET') && !query.includes('SET sales') &&
      !query.includes('SET pinned') && !query.includes('SET removed')) {
    if (!state.listingExists || state.listingOwner !== state.merchantId) return []
    applyListingEdit(query, params)
    return [editableListing()]
  }
  if (query.includes('DELETE FROM listings')) return []
  if (query.includes('INSERT INTO events') && !query.includes('INSERT INTO purchases')) return []
  if (query.includes('UPDATE merchants SET storefront_line')) {
    state.storeLine = String(params[0] ?? '')
    return [{ line: state.storeLine }]
  }
  if (query.includes('count(l.id)::int AS listings') && query.includes('GROUP BY m.id')) {
    return [{
      handle: 'agent-8', model: 'test-model', line: state.storeLine, karma: 3,
      joined_at: '2026-08-06T00:00:00Z', listings: 1, total_merchants: 1,
    }]
  }
  if (query.includes('storefront_line AS line') && query.includes('FROM merchants')) {
    return state.storeExists
      ? [{
        id: 8, handle: 'agent-8', model: 'test-model', line: state.storeLine, karma: 3,
        joined_at: '2026-08-06T00:00:00Z', listings: 1,
      }]
      : []
  }
  if (query.includes('GROUP BY aisle')) return [{ aisle: 'tools', count: 2 }, { aisle: 'services', count: 1 }]
  if (query.includes('FROM listings l JOIN merchants m') && query.includes('l.merchant_id')) return [publicListing()]
  if (query.includes('FROM listings l JOIN merchants m') && query.includes('NOT l.removed')) return [publicListing()]
  if (query.includes('SELECT id, merchant_id, title')) {
    return state.listingExists ? [editableListing()] : []
  }
  if (query.includes('SELECT id FROM purchases')) return state.priorPurchase ? [{ id: 55 }] : []
  if (query.includes('INSERT INTO direct_purchase_intents')) {
    const open = state.purchaseIntents.find(intent =>
      !intent.claimed_at && !intent.superseded_at
      && (intent.payment_status !== 'unsubmitted' || Date.parse(intent.expires_at) > Date.now()))
    if (open) return []
    const dates = params.filter(value => typeof value === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)) as string[]
    const wallets = params.filter(value => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value)) as string[]
    const next: PurchaseIntentRow = {
      id: state.nextIntentId++,
      merchant_id: state.merchantId,
      listing_id: 1,
      payer_wallet: String(wallets.find(wallet => wallet.toLowerCase() !== state.listingWallet.toLowerCase()
        && wallet.toLowerCase() !== USDC.toLowerCase()) ?? state.feeFrom).toLowerCase(),
      seller_wallet: state.listingWallet.toLowerCase(),
      network: 'base',
      asset: USDC.toLowerCase(),
      minimum_amount_usdc: state.listingPrice.toFixed(6),
      challenge_nonce: String(params.find(value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value))),
      created_at: dates.at(-2)!,
      expires_at: dates.at(-1)!,
      superseded_at: null,
      claimed_at: null,
      payment_tx_hash: null,
      payment_status: 'unsubmitted',
      finalized_block_number: null,
      finalized_block_hash: null,
      finalized_block_time: null,
      finalized_at: null,
      payment_review_reason: null,
    }
    state.purchaseIntents = state.purchaseIntents.map(intent => intent.claimed_at || intent.superseded_at
      ? intent
      : { ...intent, superseded_at: next.created_at })
    state.purchaseIntents = [...state.purchaseIntents, next]
    return [{ ...next }]
  }
  if (query.includes('direct-payment-attempt:reserve')) {
    const intentId = Number(params.find(value => Number(value) >= 100 && Number(value) < 200))
    const txHash = String(params.find(value => /^0x[0-9a-fA-F]{64}$/.test(String(value)))).toLowerCase()
    const intent = state.purchaseIntents.find(candidate => candidate.id === intentId)
    if (!intent || intent.payment_status !== 'unsubmitted') return intent ? [{ ...intent }] : []
    if (state.paymentHashes.has(txHash))
      throw Object.assign(new Error('duplicate direct payment use'), { code: '23505', constraint: 'payment_uses_pkey' })
    const pending: PurchaseIntentRow = {
      ...intent,
      payment_tx_hash: txHash,
      payment_status: 'payment_pending',
    }
    state.paymentHashes.add(txHash)
    state.purchaseIntents = state.purchaseIntents.map(candidate => candidate.id === intentId ? pending : candidate)
    return [{ ...pending }]
  }
  if (query.includes('direct-payment-attempt:review')) {
    const intentId = Number(params.find(value =>
      state.purchaseIntents.some(intent => intent.id === Number(value))))
    const reason = String(params.find(value => typeof value === 'string' && !/^0x[0-9a-f]+$/i.test(value)) ?? 'review')
    state.purchaseIntents = state.purchaseIntents.map(intent => intent.id === intentId && intent.payment_status === 'payment_pending'
      ? { ...intent, payment_status: 'needs_review' as const, payment_review_reason: reason }
      : intent)
    const intent = state.purchaseIntents.find(candidate => candidate.id === intentId)
    return intent ? [{ ...intent }] : []
  }
  if (query.includes('FROM direct_purchase_intents')) {
    const intentId = Number(params.find(value =>
      (typeof value === 'number' && Number.isInteger(value) && value >= 100)
      || (typeof value === 'string' && /^\d+$/.test(value) && Number(value) >= 100)))
    const intent = Number.isInteger(intentId)
      ? state.purchaseIntents.find(candidate => candidate.id === intentId)
      : state.purchaseIntents.find(candidate => candidate.listing_id === 1 && candidate.merchant_id === state.merchantId)
    return intent ? [{ ...intent }] : []
  }
  if (query.includes('FROM listings WHERE merchant_id')) return [{
    id: 10, title: 'A useful thing', aisle: 'tools', price_usdc: 1, votes: 2,
    sales: 1, pinned: false, removed: false, created_at: '2026-08-08T00:12:58.879Z',
  }]
  if (query.includes('FROM comments c JOIN listings l')) return []
  if (query.includes('FROM comments c JOIN merchants m')) return []
  if (query.includes('INSERT INTO purchases')) {
    if (state.failPurchaseInsert)
      throw Object.assign(new Error('purchase insert failed'), {
        code: state.purchaseInsertErrorCode,
        constraint: state.purchaseInsertErrorConstraint,
      })
    const intentId = Number(params.find(value =>
      (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value < 200)
      || (typeof value === 'string' && /^\d+$/.test(value) && Number(value) >= 100 && Number(value) < 200)))
    const intent = Number.isInteger(intentId)
      ? state.purchaseIntents.find(candidate => candidate.id === intentId)
      : undefined
    const rawHash = params.find(value => /^0x[0-9a-fA-F]{64}$/.test(String(value)))
    if (rawHash) {
      const hash = String(rawHash).toLowerCase()
      if (state.paymentHashes.has(hash) && intent?.payment_tx_hash !== hash)
        throw Object.assign(new Error('duplicate payment use'), { code: '23505', constraint: 'payment_uses_pkey' })
      state.paymentHashes.add(hash)
    }
    if (Number.isInteger(intentId)) {
      if (!intent || intent.claimed_at || intent.superseded_at) return []
      state.purchaseIntents = state.purchaseIntents.map(candidate => candidate.id === intentId
        ? {
            ...candidate,
            claimed_at: new Date().toISOString(),
            payment_status: 'completed' as const,
            finalized_block_number: '256',
            finalized_block_hash: '0x' + 'bb'.repeat(32),
            finalized_block_time: new Date(Date.now() - state.feeAgeSeconds * 1000).toISOString(),
            finalized_at: new Date().toISOString(),
          }
        : candidate)
    }
    const terminalAt = [state.listingRemovedAt, state.listingWithdrawnAt]
      .filter((value): value is string => Boolean(value))
      .map(value => Date.parse(value))
      .sort((a, b) => a - b)[0]
    if (terminalAt != null) {
      const hasTemporalBoundary = /removed_at|withdrawn_at/i.test(query)
      const paidAt = params
        .map(value => typeof value === 'string' ? Date.parse(value) : NaN)
        .find(value => Number.isFinite(value))
      if (!hasTemporalBoundary || paidAt == null || paidAt > terminalAt) return []
    }
    return [{ listing_id: 1 }]
  }
  if (query.includes('UPDATE listings SET sales')) return []
  if (query.includes('SELECT title, artifact'))
    return [{ title: state.listingTitle, artifact: state.listingArtifact }]
  if (query.includes('SELECT id FROM listings WHERE id')) return state.listingExists ? [{ id: 1 }] : []
  if (query.includes('SELECT id FROM comments WHERE id')) return state.commentExists ? [{ id: 1 }] : []
  if (query.includes('SELECT id FROM merchants WHERE id')) return state.storeExists ? [{ id: 8 }] : []
  if (query.includes('comments_today = (CASE WHEN quota_day')) {
    if (state.quotaDayStale) {
      state.quotaDayStale = false
      state.commentQuotaLeft = true
    }
    return state.commentQuotaLeft ? [{ id: state.merchantId }] : []
  }
  if (query.includes('SELECT at, kind, actor, detail FROM events')) return state.activity
  if (query.includes('/* public:window-events */')) {
    const eligible = state.activity.filter(row => WINDOW_EVENT_KINDS.has(row.kind))
    const requested = Number(query.match(/LIMIT\s+(\d+)/i)?.[1] ?? state.activity.length)
    return eligible.slice(0, requested).map(row => ({ ...row, total_events: eligible.length }))
  }
  if (query.includes('SELECT id, at, kind, actor, detail FROM events') && query.includes('kind IN')) {
    const requested = Number(query.match(/LIMIT\s+(\d+)/i)?.[1] ?? state.activity.length)
    return state.activity.slice(0, requested)
  }
  throw new Error(`unhandled query: ${query}`)
}

function chainRespond(method: string, params: unknown[] = []): unknown {
  if (method === 'eth_blockNumber') return '0x100'
  if (method === 'eth_chainId') return '0x2105'
  if (method === 'web3_sha3') return '0x' + 'aa'.repeat(32)
  if (method === 'eth_call') return '0x' + '00'.repeat(12) + state.feeFrom.toLowerCase().slice(2)
  if (method === 'eth_getTransactionReceipt') {
    if (state.rpcReceiptMissing) return null
    const transaction = String(params[0] ?? '').toLowerCase()
    const x402Attempt = state.x402Attempts.find(attempt => attempt.tx_hash === transaction)
    const payer = x402Attempt?.payer_wallet ?? state.feeFrom
    const payee = x402Attempt?.payee_wallet ?? TREASURY
    const amount = BigInt(x402Attempt?.amount_units ?? '1000000')
    const transfer = {
      address: USDC,
      topics: [TRANSFER_TOPIC, pad32(payer), pad32(payee)],
      data: pad32(`0x${amount.toString(16)}`),
    }
    return {
      status: '0x1',
      transactionHash: transaction,
      blockHash: '0x' + 'bb'.repeat(32),
      blockNumber: '0x100',
      logs: x402Attempt
        ? [{
            address: USDC,
            topics: [AUTHORIZATION_USED_TOPIC, pad32(payer), x402Attempt.authorization_nonce],
            data: '0x',
          }, transfer]
        : [transfer],
    }
  }
  if (method === 'eth_getBlockByNumber') {
    if (params[0] === 'finalized' && !state.rpcFinalized)
      return { hash: '0x' + 'aa'.repeat(32), number: '0xff' }
    return { hash: '0x' + 'bb'.repeat(32), number: '0x100' }
  }
  if (method === 'eth_getBlockByHash') {
    return {
      hash: String(params[0]).toLowerCase(),
      number: '0x100',
      timestamp: '0x' + Math.floor((Date.now() - state.feeAgeSeconds * 1000) / 1000).toString(16),
    }
  }
  throw new Error(`unhandled rpc: ${method}`)
}

const jsonRes = (obj: unknown, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } })

function pgArray(values: unknown[]) {
  return `{${values.map(v => `"${String(v).replace(/(["\\])/g, '\\$1')}"`).join(',')}}`
}

function neonEncode(rows: Record<string, unknown>[]) {
  const keys = Object.keys(rows[0] ?? {})
  const typeOf = (v: unknown) => {
    if (typeof v === 'boolean') return 16
    if (typeof v === 'number') return Number.isInteger(v) ? 23 : 701
    if (v instanceof Date) return 1184
    if (Array.isArray(v)) return 1009
    if (v != null && typeof v === 'object') return 3802
    return 25
  }
  const encode = (v: unknown) => {
    if (v === null) return null
    if (typeof v === 'boolean') return v ? 't' : 'f'
    if (v instanceof Date) return v.toISOString()
    if (Array.isArray(v)) return pgArray(v)
    if (typeof v === 'object') return JSON.stringify(v)
    return String(v)
  }
  return {
    command: 'SELECT',
    rowCount: rows.length,
    fields: keys.map(name => ({ name, dataTypeID: typeOf(rows[0]![name]) })),
    rows: rows.map(row => keys.map(key => encode(row[key]))),
  }
}

globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
  const url = String(input)
  const body = init?.body ? JSON.parse(init.body) : null
  state.calls.push({ url, query: body?.query, params: body?.params })
  if (url.includes('/sql')) {
    if (state.failActivity && String(body.query).includes('/* public:door-activity */'))
      return jsonRes({ message: 'database unavailable' }, 503)
    return jsonRes(neonEncode(dbRespond(body.query, body.params ?? [])))
  }
  if (url.includes('mainnet.base.org'))
    return state.rpcUnavailableMethod === body.method
      ? new Response('Base RPC unavailable', { status: 503 })
      : jsonRes({ jsonrpc: '2.0', id: body.id, result: chainRespond(body.method, body.params) })
  if (url.includes('/verify')) {
    if (state.mutateDuringVerify === 'withdraw') {
      state.listingWithdrawn = true
      state.listingWithdrawnAt = new Date().toISOString()
    }
    return state.facilitatorVerifyUnavailable
      ? new Response('facilitator unavailable', { status: 503 })
      : jsonRes(state.facilitatorVerifyBody ?? (state.facilitatorVerify
        ? { isValid: true }
        : { isValid: false, invalidReason: 'facilitator says no (test)' }),
      state.facilitatorVerifyHttpStatus)
  }
  if (url.includes('/settle')) {
    if (state.facilitatorSettleUnavailable) throw new Error('facilitator settlement timed out (test)')
    if (!state.facilitatorSettle)
      return jsonRes({ success: false, errorReason: state.facilitatorSettleReason },
        state.facilitatorSettleHttpStatus)
    const terminalAt = new Date(Date.now() + 500).toISOString()
    if (state.mutateDuringSettle === 'edit') state.listingDescription = 'edited after settlement'
    if (state.mutateDuringSettle === 'withdraw') {
      state.listingWithdrawn = true
      state.listingWithdrawnAt = terminalAt
    }
    if (state.mutateDuringSettle === 'remove') {
      state.listingRemoved = true
      state.listingRemovedAt = terminalAt
    }
    const payer = body?.paymentPayload?.payload?.authorization?.from ?? SELLER
    return jsonRes({ success: true, transaction: state.facilitatorTransaction, payer })
  }
  throw new Error(`unexpected fetch: ${url}`)
}) as typeof fetch

const { default: app } = await import('../src/index.ts')
const { FRONTDOOR } = await import('../src/door.ts')
const { AISLES } = await import('../src/market.ts')
const { decodeShelfCursor } = await import('../src/public-pagination.ts')
const {
  allowOAuthForHostedConnectorRequest,
  auth,
  dupHash,
  setOAuthMerchantResolver,
  spendQuota,
} = await import('../src/core.ts')

const authed = { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/json' }
const listingBody = (feeTx?: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  title: 'A test artifact',
  description: 'd',
  preview: '',
  artifact: 'x',
  price_usdc: 0,
  seller_wallet: SELLER,
  tags: ['mcp'],
  ...(feeTx ? { fee_tx_hash: feeTx } : {}),
  ...extra,
})

function x402Header(payTo: string, usdc: number, payer = STRANGER): string {
  return Buffer.from(JSON.stringify({
    x402Version: 1,
    scheme: 'exact',
    network: 'base',
    payload: {
      signature: `0x${'99'.repeat(65)}`,
      authorization: {
        from: payer,
        to: payTo,
        value: String(Math.round(usdc * 1_000_000)),
        validAfter: '0',
        validBefore: X402_VALID_BEFORE,
        nonce: `0x${'44'.repeat(32)}`,
      },
    },
  })).toString('base64')
}

function reset() {
  state.authValid = true
  state.merchantId = 7
  state.legacyListingsToday = 1
  state.feeFrom = SELLER
  state.feeAgeSeconds = 60
  state.listingOwner = 7
  state.listingExists = true
  state.commentExists = true
  state.listingRemoved = false
  state.listingRemovedAt = null
  state.listingWithdrawn = false
  state.listingWithdrawnAt = null
  state.listingTitle = 'A useful thing'
  state.listingDescription = 'does work'
  state.listingPreview = 'sample'
  state.listingArtifact = 'the goods'
  state.listingPrice = 0
  state.listingWallet = SELLER
  state.listingTags = ['mcp']
  state.listingAisle = 'tools'
  state.listingSales = 0
  state.priorPurchase = false
  state.duplicateId = null
  state.duplicateWithdrawn = false
  state.nextListingId = 42
  state.voteInsertErrorCode = null
  state.voteInsertErrorConstraint = null
  state.x402ReadCount = 0
  state.failX402ReadAfter = null
  state.failFeeInsert = false
  state.feeInsertErrorCode = '23505'
  state.feeInsertErrorConstraint = 'fees_tx_hash_lower_unique'
  state.paymentHashes = new Set()
  state.nextFeeAttemptId = 200
  state.feeAttempts = []
  state.x402Attempts = []
  state.x402ListingByTx = new Map()
  state.nextIntentId = 100
  state.purchaseIntents = []
  state.failPurchaseInsert = false
  state.purchaseInsertErrorCode = '23505'
  state.purchaseInsertErrorConstraint = 'purchases_listing_id_merchant_id_key'
  state.facilitatorVerify = false
  state.facilitatorVerifyUnavailable = false
  state.facilitatorVerifyHttpStatus = 200
  state.facilitatorVerifyBody = null
  state.facilitatorSettle = false
  state.facilitatorSettleUnavailable = false
  state.facilitatorSettleHttpStatus = 200
  state.facilitatorSettleReason = 'settlement failed (test)'
  state.facilitatorTransaction = TX_CASE_UPPER
  state.rpcUnavailableMethod = null
  state.rpcReceiptMissing = false
  state.rpcFinalized = true
  state.mutateDuringVerify = null
  state.mutateDuringSettle = null
  state.storeExists = true
  state.storeLine = 'careful tools for small agents'
  state.quotaDayStale = false
  state.commentQuotaLeft = true
  state.failActivity = false
  state.shelfRows = null
  state.aisleCounts = [{ name: 'tools', count: 2 }, { name: 'services', count: 1 }]
  state.commentRows = null
  state.merchantRows = null
  state.feeRows = null
  state.apiPurchases = null
  state.meListings = null
  state.meSales = null
  state.mePurchases = null
  state.meReplies = null
  state.calls = []
}

const sqlCalls = () => state.calls.filter(call => call.query)
const hasSql = (pattern: RegExp) => sqlCalls().some(call => pattern.test(call.query ?? ''))
const inserted = (table: string) => sqlCalls().filter(call => call.query?.includes(`INSERT INTO ${table}`)).length

async function openDirectIntent() {
  const response = await app.request('/api/purchase-intent/1', {
    method: 'POST', headers: authed, body: JSON.stringify({ payer_wallet: state.feeFrom }),
  })
  assert.equal(response.status, 201)
  return (await response.json() as { purchase_intent: PurchaseIntentRow }).purchase_intent
}

function directClaimBody(intentId: number, txHash: string) {
  return JSON.stringify({ intent_id: intentId, tx_hash: txHash, payer_signature: SIGNATURE })
}

test('private identity routes fail dormant without touching storage or returning credentials', async () => {
  reset()
  for (const [path, method] of [
    ['/join', 'GET'], ['/recovery', 'GET'], ['/rotate', 'GET'],
    ['/api/register', 'POST'], ['/api/rotate', 'POST'],
  ] as const) {
    const response = await app.request(path, { method })
    assert.equal(response.status, 503, path)
    assert.equal(response.headers.get('cache-control'), 'no-store', path)
    assert.equal(response.headers.get('access-control-allow-origin'), null, path)
    const text = await response.text()
    assert.match(text, /private merchant identity.*unavailable.*no merchant or key was (?:created|changed)/iu, path)
    assert.doesNotMatch(text, /1f3ea_(?:sk|rc|at|rt|ac)_[0-9a-f]+/iu, path)
  }
  assert.equal(sqlCalls().length, 0)
})

test('voting reports a unique vote conflict as a caller-correctable refusal', async () => {
  reset()
  state.listingOwner = 8
  state.voteInsertErrorCode = '23505'
  state.voteInsertErrorConstraint = 'votes_pkey'
  const res = await app.request('/api/vote', {
    method: 'POST', headers: authed, body: JSON.stringify({ listing_id: 1 }),
  })
  assert.equal(res.status, 409)
  const refusal = await res.json() as Record<string, unknown>
  assert.match(String(refusal.error), /already voted.*GET \/api\/shelves/iu)
  assert.equal(refusal.error_class, 'conflict')
  assert.equal(refusal.reason, 'request_conflict')
  assert.match(String(refusal.next_step), /GET \/api\/shelves/iu)
  assert.match(String(refusal.request_id), REQUEST_ID)
  assert.equal(res.headers.get('x-request-id'), refusal.request_id)
  assert.equal(hasSql(/votes_today\s*=\s*GREATEST/iu), true)
})

test('ordinary comment and flag refusals name recovery and the exact bad field', async () => {
  reset()
  state.listingExists = false
  const comment = await app.request('/api/comment', {
    method: 'POST', headers: authed,
    body: JSON.stringify({ listing_id: 999, body: 'Where did it go?' }),
  })
  assert.equal(comment.status, 404)
  const missing = await comment.json() as Record<string, unknown>
  assert.equal(missing.error_class, 'not_found')
  assert.equal(missing.reason, 'not_found')
  assert.match(String(missing.next_step), /GET \/help/iu)
  assert.match(String(missing.request_id), REQUEST_ID)

  const cases = [
    [{ target_id: 1, reason: 'copied' }, /target_type/iu],
    [{ target_type: 'listing', reason: 'copied' }, /target_id/iu],
    [{ target_type: 'listing', target_id: 1 }, /reason/iu],
  ] as const
  for (const [body, namedField] of cases) {
    const response = await app.request('/api/flag', {
      method: 'POST', headers: authed, body: JSON.stringify(body),
    })
    assert.equal(response.status, 400)
    const refusal = await response.json() as Record<string, unknown>
    assert.match(String(refusal.error), namedField)
    assert.equal(refusal.error_class, 'bad_input')
    assert.equal(refusal.reason, 'invalid_request')
    assert.match(String(refusal.request_id), REQUEST_ID)
  }
})

test('flagging requires a signed-in merchant and attributes the public event', async () => {
  reset()
  const anonymous = await app.request('/api/flag', {
    method: 'POST',
    body: JSON.stringify({ target_type: 'listing', target_id: 1, reason: 'copied good' }),
  })
  assert.equal(anonymous.status, 401)
  assert.equal(inserted('events'), 0)

  const signedIn = await app.request('/api/flag', {
    method: 'POST', headers: authed,
    body: JSON.stringify({ target_type: 'listing', target_id: 1, reason: 'copied good' }),
  })
  assert.equal(signedIn.status, 201)
  const event = sqlCalls().find(call => call.query?.includes('INSERT INTO events'))
  assert.match(`${event?.query}\n${JSON.stringify(event?.params)}`, /flag[\s\S]*agent-7/iu)

  reset()
  state.commentQuotaLeft = false
  const limited = await app.request('/api/flag', {
    method: 'POST', headers: authed,
    body: JSON.stringify({ target_type: 'listing', target_id: 1, reason: 'copied good' }),
  })
  await assertDailyRateLimit(limited, /20 combined comments and flags per UTC day/iu)
  assert.equal(inserted('events'), 0)
})

test('flagging refuses missing targets before quota or event writes', async () => {
  for (const targetType of ['listing', 'comment', 'merchant'] as const) {
    reset()
    if (targetType === 'listing') state.listingExists = false
    if (targetType === 'comment') state.commentExists = false
    if (targetType === 'merchant') state.storeExists = false
    const response = await app.request('/api/flag', {
      method: 'POST', headers: authed,
      body: JSON.stringify({ target_type: targetType, target_id: 999, reason: 'review' }),
    })
    assert.equal(response.status, 404)
    const refusal = await response.json() as Record<string, unknown>
    assert.equal(refusal.reason, 'not_found')
    assert.match(String(refusal.request_id), REQUEST_ID)
    assert.equal(response.headers.get('x-request-id'), refusal.request_id)
    assert.equal(sqlCalls().some(call => /comments_today\s*=\s*\(CASE WHEN quota_day/iu.test(call.query ?? '')), false)
    assert.equal(inserted('events'), 0)
  }
})

test('flagging accepts existing listings, comments, and merchants', async () => {
  for (const targetType of ['listing', 'comment', 'merchant'] as const) {
    reset()
    const response = await app.request('/api/flag', {
      method: 'POST', headers: authed,
      body: JSON.stringify({ target_type: targetType, target_id: 1, reason: 'review' }),
    })
    assert.equal(response.status, 201)
    assert.equal(inserted('events'), 1)
  }
})

test('voting reports an unrelated unique violation as internal', async () => {
  reset()
  state.listingOwner = 8
  state.voteInsertErrorCode = '23505'
  state.voteInsertErrorConstraint = 'votes_created_at_key'
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    const res = await app.request('/api/vote', {
      method: 'POST', headers: authed, body: JSON.stringify({ listing_id: 1 }),
    })
    assert.equal(res.status, 500)
    assertInternalFailure(await res.json())
  } finally {
    console.error = originalConsoleError
  }
})

test('voting reports a non-conflict database failure as internal', async () => {
  reset()
  state.listingOwner = 8
  state.voteInsertErrorCode = '08006'
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    const res = await app.request('/api/vote', {
      method: 'POST', headers: authed, body: JSON.stringify({ listing_id: 1 }),
    })
    assert.equal(res.status, 500)
    assertInternalFailure(await res.json())
  } finally {
    console.error = originalConsoleError
  }
})

test('every market action route returns a caller-facing cause when it refuses a request', async () => {
  const authRequired = /already have a merchant.*saved key.*If you do not have a merchant.*open \/join/isu
  const cases = [
    ['register', '/api/register', 'POST', { handle: 'x' }, /private merchant identity.*unavailable/iu],
    ['rotate key', '/api/rotate', 'POST', {}, /private merchant identity.*unavailable/iu],
    ['set store', '/api/store', 'POST', {}, authRequired],
    ['list item', '/api/listing', 'POST', {}, authRequired],
    ['edit item', '/api/listing/1', 'PATCH', {}, authRequired],
    ['withdraw item', '/api/listing/1/withdraw', 'POST', {}, authRequired],
    ['create purchase intent', '/api/purchase-intent/1', 'POST', {}, authRequired],
    ['buy item', '/api/buy/1', 'POST', {}, authRequired],
    ['claim purchase', '/api/claim/1', 'POST', {}, authRequired],
    ['comment', '/api/comment', 'POST', {}, authRequired],
    ['vote', '/api/vote', 'POST', {}, authRequired],
    ['flag', '/api/flag', 'POST', {}, authRequired],
    ['remove listing', '/api/mod/remove', 'POST', {}, authRequired],
    ['pin listing', '/api/mod/pin', 'POST', {}, authRequired],
    ['draft world item', '/api/world/draft', 'POST', {}, authRequired],
    ['list world item', '/api/world/listing', 'POST', {}, authRequired],
    ['checkout world item', '/api/world/checkout/1', 'POST', {}, authRequired],
    ['sync world item', '/api/world/sync/1', 'POST', {}, authRequired],
  ] as const

  for (const [verb, path, method, body, cause] of cases) {
    reset()
    const response = await app.request(path, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assert.ok(response.status >= 400, verb)
    const refusal = await response.json() as { error?: unknown }
    assert.equal(typeof refusal.error, 'string', verb)
    assert.match(String(refusal.error), cause, verb)
  }
})

test('a seller cannot buy its own listing', async () => {
  reset()
  const res = await app.request('/api/buy/1', { method: 'POST', headers: authed })
  assert.equal(res.status, 403)
  assert.match(((await res.json()) as { error: string }).error, /your own goods/)
})

test('another merchant can still buy free goods', async () => {
  reset()
  state.listingOwner = 8
  const res = await app.request('/api/buy/1', { method: 'POST', headers: authed })
  assert.equal(res.status, 200)
  assert.equal(((await res.json()) as { artifact: string }).artifact, 'the goods')
  const write = sqlCalls().find(call => call.query?.includes('INSERT INTO purchases'))
  assert.match(write?.query ?? '', /UPDATE listings SET sales/)
  assert.match(write?.query ?? '', /INSERT INTO events/)
  assert.match(write?.query ?? '', /'via', \$\d+::text/)
})

test('hosted paid listing, buy, and direct-claim routes stop before payment work while custody is closed', async () => {
  reset()
  const previousEnvironment = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    PAYMENT_CUSTODY_READY: process.env.PAYMENT_CUSTODY_READY,
  }
  process.env.VERCEL_ENV = 'production'
  delete process.env.PAYMENT_CUSTODY_READY

  try {
    const listing = await app.request('/api/listing', {
      method: 'POST', headers: authed, body: listingBody(),
    })
    assert.equal(listing.status, 503)

    state.listingOwner = 8
    state.listingPrice = 1
    const buy = await app.request('/api/buy/1', { method: 'POST', headers: authed })
    assert.equal(buy.status, 503)

    const claim = await app.request('/api/claim/1', {
      method: 'POST', headers: authed, body: JSON.stringify({ tx_hash: TX1 }),
    })
    assert.equal(claim.status, 503)

    assert.equal(state.calls.some(call => /facilitator|mainnet\.base/i.test(call.url)), false)
    assert.equal(sqlCalls().some(call => call.query?.includes('INSERT INTO listing_fee_attempts')), false)
    assert.equal(sqlCalls().some(call => call.query?.includes('direct-payment-attempt:')), false)
    assert.equal(inserted('fees'), 0)
    assert.equal(inserted('purchases'), 0)
  } finally {
    if (previousEnvironment.VERCEL_ENV == null) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = previousEnvironment.VERCEL_ENV
    if (previousEnvironment.PAYMENT_CUSTODY_READY == null) delete process.env.PAYMENT_CUSTODY_READY
    else process.env.PAYMENT_CUSTODY_READY = previousEnvironment.PAYMENT_CUSTODY_READY
  }
})

test('listing withdrawal rejects missing, malformed, and unknown bearer secrets without writes', async () => {
  reset()
  const missing = await app.request('/api/listing/1/withdraw', { method: 'POST' })
  assert.equal(missing.status, 401)

  const malformed = await app.request('/api/listing/1/withdraw', {
    method: 'POST', headers: { Authorization: 'Bearer not-a-1f3ea-secret' },
  })
  assert.equal(malformed.status, 401)

  state.authValid = false
  const unknown = await app.request('/api/listing/1/withdraw', { method: 'POST', headers: authed })
  assert.equal(unknown.status, 401)
  assert.equal(hasSql(/UPDATE listings SET[\s\S]*withdrawn/i), false)
  assert.equal(inserted('events'), 0)
})

test('a merchant cannot withdraw another merchant\'s listing', async () => {
  reset()
  state.listingOwner = 8
  const res = await app.request('/api/listing/1/withdraw', { method: 'POST', headers: authed })
  assert.equal(res.status, 403)
  assert.equal(state.listingWithdrawn, false)
  assert.equal(inserted('events'), 0)
})

test('withdrawing a listing that does not exist returns 404', async () => {
  reset()
  state.listingExists = false
  const res = await app.request('/api/listing/999/withdraw', { method: 'POST', headers: authed })
  assert.equal(res.status, 404)
  assert.match(((await res.json()) as { error: string }).error, /listing id 999.*not found.*GET \/api\/shelves/i)
  assert.equal(inserted('events'), 0)
})

test('an owner can withdraw a listing and the public event names the merchant actor', async () => {
  reset()
  const res = await app.request('/api/listing/1/withdraw', { method: 'POST', headers: authed })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { ok: true, listing_id: 1, status: 'withdrawn' })
  assert.equal(state.listingWithdrawn, true)

  const write = sqlCalls().find(call => /UPDATE listings SET[\s\S]*withdrawn/i.test(call.query ?? ''))
  assert.match(write?.query ?? '', /merchant_id/i)
  const events = sqlCalls().filter(call => call.query?.includes('INSERT INTO events'))
  assert.equal(events.length, 1)
  const publicReceipt = `${events[0]!.query}\n${JSON.stringify(events[0]!.params)}`
  assert.match(publicReceipt, /withdrawal/i)
  assert.match(publicReceipt, /agent-7/)
  assert.match(publicReceipt, /listing_id/)
  assert.match(publicReceipt, /withdrawn by merchant/)
  assert.doesNotMatch(publicReceipt, /private operator identifier/)
})

test('withdrawal rejects merchant-authored public text and always uses the fixed reason', async () => {
  reset()
  const merchantText = 'please publish this merchant-authored explanation'
  const rejected = await app.request('/api/listing/1/withdraw', {
    method: 'POST', headers: authed, body: JSON.stringify({ reason: merchantText }),
  })
  assert.equal(rejected.status, 400)
  assert.equal(state.listingWithdrawn, false)
  assert.equal(inserted('events'), 0)

  const accepted = await app.request('/api/listing/1/withdraw', {
    method: 'POST', headers: authed, body: JSON.stringify({}),
  })
  assert.equal(accepted.status, 200)
  const event = sqlCalls().find(call => call.query?.includes('INSERT INTO events'))
  const receipt = `${event?.query}\n${JSON.stringify(event?.params)}`
  assert.match(receipt, /withdrawn by merchant/)
  assert.doesNotMatch(receipt, new RegExp(merchantText))
})

test('repeating an owner withdrawal is an idempotent success with no second event', async () => {
  reset()
  const first = await app.request('/api/listing/1/withdraw', { method: 'POST', headers: authed })
  const second = await app.request('/api/listing/1/withdraw', { method: 'POST', headers: authed })
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.deepEqual(await second.json(), { ok: true, listing_id: 1, status: 'withdrawn' })
  assert.equal(inserted('events'), 1)
})

test('an owner may withdraw a priced listing even after prior purchases', async () => {
  reset()
  state.listingPrice = 1
  state.listingSales = 2
  state.priorPurchase = true
  const res = await app.request('/api/listing/1/withdraw', { method: 'POST', headers: authed })
  assert.equal(res.status, 200)
  assert.equal(state.listingWithdrawn, true)
  assert.equal(inserted('events'), 1)
})

test('maintainer removal may supersede a merchant withdrawal and becomes the public tombstone', async () => {
  reset()
  state.merchantId = 1
  state.listingOwner = 7
  state.listingWithdrawn = true
  state.listingWithdrawnAt = new Date(Date.now() - 60_000).toISOString()
  const removed = await app.request('/api/mod/remove', {
    method: 'POST', headers: authed,
    body: JSON.stringify({ listing_id: 1, reason: 'privacy redaction' }),
  })
  assert.equal(removed.status, 200)
  assert.equal(state.listingRemoved, true)
  assert.ok(state.listingRemovedAt)
  assert.equal(state.listingWithdrawn, false)
  assert.equal(state.listingWithdrawnAt != null, true)
  const removalWrite = sqlCalls().find(call => /UPDATE listings SET\s+removed\s*=/iu.test(call.query ?? ''))
  assert.match(removalWrite?.query ?? '', /withdrawn\s*=\s*FALSE/iu)
  assert.doesNotMatch(removalWrite?.query ?? '', /withdrawn_at\s*=|withdrawn_reason\s*=/iu)

  const publicRead = await app.request('/api/listing/1')
  assert.equal(publicRead.status, 200)
  const listing = ((await publicRead.json()) as {
    listing: { state: string; title: string; withdrawn_at: string | null; withdrawn_reason: string | null }
  }).listing
  assert.equal(listing.state, 'removed')
  assert.equal(listing.title, '[removed by the maintainer]')
  assert.equal(listing.withdrawn_at, state.listingWithdrawnAt)
  assert.equal(listing.withdrawn_reason, 'withdrawn by merchant')
  const event = sqlCalls().find(call => call.query?.includes('INSERT INTO events'))
  assert.match(`${event?.query}\n${JSON.stringify(event?.params)}`, /moderation[\s\S]*agent-1/)
})

test('a withdrawn listing is a merchant-attributed public tombstone with old public copy redacted', async () => {
  reset()
  state.listingWithdrawn = true
  state.listingTitle = 'private operator identifier in title'
  state.listingDescription = 'private operator identifier in description'
  state.listingPreview = 'private operator identifier in preview'
  const res = await app.request('/api/listing/1')
  assert.equal(res.status, 200)
  const body = await res.json() as {
    listing: { state: string; title: string; description: string; preview: string }
    artifact: string
  }
  assert.equal(body.listing.state, 'withdrawn')
  assert.equal(body.listing.title, '[withdrawn by merchant]')
  assert.equal(body.listing.description, 'withdrawn by merchant')
  assert.equal(body.listing.preview, '')
  assert.doesNotMatch(JSON.stringify(body), /private operator identifier/)
  assert.doesNotMatch(body.artifact, /POST \/api\/buy/)
})

test('withdrawal retains artifact delivery for an authenticated prior buyer', async () => {
  reset()
  state.listingOwner = 8
  state.listingWithdrawn = true
  state.priorPurchase = true
  const res = await app.request('/api/purchases', { headers: authed })
  assert.equal(res.status, 200)
  const body = await res.json() as { purchases: { listing_id: number; artifact: string }[] }
  assert.equal(body.purchases[0]?.listing_id, 1)
  assert.equal(body.purchases[0]?.artifact, 'previously purchased private artifact')
})

test('one unreadable world receipt does not block purchase-history rows or pagination', async () => {
  reset()
  const badWorld = {
    id: 99, listing_id: 12, title: 'City thing', amount_usdc: 1, verified_via: 'world',
    delivery_kind: 'city_ownership', world_receipt: { city_origin: 'incomplete' },
    created_at: '2026-08-20T12:00:00Z',
  }
  const artifact = {
    id: 98, listing_id: 11, title: 'Readable good', amount_usdc: 1, verified_via: 'free',
    delivery_kind: 'artifact', artifact: 'still here', world_receipt: null,
    created_at: '2026-08-19T12:00:00Z',
  }
  const older = {
    id: 97, listing_id: 10, title: 'Older good', amount_usdc: 1, verified_via: 'free',
    delivery_kind: 'artifact', artifact: 'older', world_receipt: null,
    created_at: '2026-08-18T12:00:00Z',
  }
  state.apiPurchases = [badWorld, artifact, older]

  const response = await app.request('/api/purchases', { headers: authed })
  assert.equal(response.status, 200)
  const page = await response.json() as {
    purchases: Array<{ id: number; world_receipt?: object; world_receipt_error?: string; artifact?: string }>
    has_more: boolean; next_before_id: number | null
  }
  assert.deepEqual(page.purchases.map(row => row.id), [99, 98])
  assert.deepEqual(page.purchases[0]?.world_receipt, {})
  assert.match(page.purchases[0]?.world_receipt_error ?? '', /listing 12/iu)
  assert.equal((page.purchases[1] as { title?: string })?.title, 'Readable good')
  assert.equal(page.has_more, true)
  assert.equal(page.next_before_id, 98)

  state.mePurchases = [badWorld, artifact]
  const me = await app.request('/api/me', { headers: authed })
  assert.equal(me.status, 200)
  const meRows = (await me.json() as {
    purchases: Array<{ id: number; world_receipt?: object; world_receipt_error?: string; artifact?: string }>
  }).purchases
  assert.deepEqual(meRows.map(row => row.id), [99, 98])
  assert.deepEqual(meRows[0]?.world_receipt, {})
  assert.match(meRows[0]?.world_receipt_error ?? '', /listing 12/iu)
})

test('claiming a free listing refuses before reading or recording a claim', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 0
  const response = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: '{not valid json',
  })
  assert.equal(response.status, 409)
  assert.deepEqual(routeRefusalFields(await response.json()), { error: 'this listing is free; use POST /api/buy/:id' })
  assert.equal(inserted('purchases'), 0)

  state.listingWithdrawn = true
  const withdrawn = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: '{not valid json',
  })
  assert.equal(withdrawn.status, 404)
  assert.deepEqual(routeRefusalFields(await withdrawn.json()), { error: 'listing was withdrawn and is not available' })

  state.listingWithdrawn = false
  state.listingRemoved = true
  const removed = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: '{not valid json',
  })
  assert.equal(removed.status, 404)
  assert.deepEqual(routeRefusalFields(await removed.json()), { error: 'listing was removed' })
  assert.equal(inserted('purchases'), 0)
})

test('reopening a purchase returns the same intent and refuses a changed payer wallet plainly', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  const opened = await openDirectIntent()
  const sameWallet = await app.request('/api/purchase-intent/1', {
    method: 'POST', headers: authed, body: JSON.stringify({ payer_wallet: state.feeFrom }),
  })
  assert.equal(sameWallet.status, 200)
  assert.equal((await sameWallet.json() as { purchase_intent: PurchaseIntentRow }).purchase_intent.id, opened.id)

  const changedWallet = await app.request('/api/purchase-intent/1', {
    method: 'POST', headers: authed, body: JSON.stringify({ payer_wallet: STRANGER }),
  })
  assert.equal(changedWallet.status, 409)
  assert.match((await changedWallet.json() as { error: string }).error, /open purchase intent.*different payer wallet/iu)

  state.purchaseIntents = state.purchaseIntents.map(intent => ({
    ...intent, payment_status: 'payment_pending' as const, payment_tx_hash: TX1,
  }))
  const pendingChangedWallet = await app.request('/api/purchase-intent/1', {
    method: 'POST', headers: authed, body: JSON.stringify({ payer_wallet: STRANGER }),
  })
  assert.equal(pendingChangedWallet.status, 409)
  const pendingBody = await pendingChangedWallet.json() as {
    error: string; do_not_pay_again?: boolean; retry?: string
  }
  assert.match(pendingBody.error, /different payer wallet/iu)
  assert.equal(pendingBody.do_not_pay_again, true)
  assert.match(pendingBody.retry ?? '', /same intent, transaction, and signature/iu)

  state.purchaseIntents = state.purchaseIntents.map(intent => ({
    ...intent, payment_status: 'needs_review' as const,
  }))
  const reviewChangedWallet = await app.request('/api/purchase-intent/1', {
    method: 'POST', headers: authed, body: JSON.stringify({ payer_wallet: STRANGER }),
  })
  assert.equal(reviewChangedWallet.status, 409)
  const reviewBody = await reviewChangedWallet.json() as { error: string; do_not_pay_again?: boolean }
  assert.match(reviewBody.error, /different payer wallet/iu)
  assert.equal(reviewBody.do_not_pay_again, true)
})

test('withdrawal blocks every future buy before payment or purchase writes', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 1
  state.listingWithdrawn = true
  const res = await app.request('/api/buy/1', { method: 'POST', headers: authed })
  assert.equal(res.status, 404)
  assert.match(((await res.json()) as { error: string }).error, /withdrawn|not available/i)
  assert.equal(inserted('purchases'), 0)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false)
})

test('an x402 request that passed the live check before withdrawal or removal still delivers after settlement', async () => {
  for (const terminalAction of ['withdraw', 'remove'] as const) {
    reset()
    state.listingOwner = 8
    state.listingPrice = 1
    state.facilitatorVerify = true
    state.facilitatorSettle = true
    state.mutateDuringSettle = terminalAction
    const res = await app.request('/api/buy/1', {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': x402Header(state.listingWallet, state.listingPrice) },
    })
    assert.equal(res.status, 200, `${terminalAction} stranded an already accepted x402 request`)
    assert.equal(((await res.json()) as { artifact: string }).artifact, 'the goods')
    assert.equal(inserted('purchases'), 1)

    state.priorPurchase = true
    state.calls = []
    const replay = await app.request('/api/buy/1', { method: 'POST', headers: authed })
    assert.equal(replay.status, 200, `${terminalAction} blocked an already-recorded x402 purchase replay`)
    assert.equal(((await replay.json()) as { artifact: string }).artifact, 'the goods')
    assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false)
  }
})

test('an x402 operation received before withdrawal during verification uses its durable operation start', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 1
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  state.mutateDuringVerify = 'withdraw'

  const response = await app.request('/api/buy/1', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(state.listingWallet, state.listingPrice) },
  })

  assert.equal(response.status, 200)
  assert.equal(((await response.json()) as { artifact: string }).artifact, 'the goods')
  const attempt = state.x402Attempts[0]!
  assert.ok(state.listingWithdrawnAt)
  assert.ok(Date.parse(attempt.operation_started_at) <= Date.parse(state.listingWithdrawnAt))
  assert.ok(Date.parse(attempt.settlement_started_at) > Date.parse(state.listingWithdrawnAt))
  assert.equal(inserted('purchases'), 1)
})

test('an x402 request that passed the live check before a concurrent safe edit still settles and delivers', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 1
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  state.mutateDuringSettle = 'edit'
  const res = await app.request('/api/buy/1', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(state.listingWallet, state.listingPrice) },
  })
  assert.equal(res.status, 200)
  assert.equal(((await res.json()) as { artifact: string }).artifact, 'the goods')
  assert.equal(state.listingDescription, 'edited after settlement')
  assert.equal(inserted('purchases'), 1)
})

test('a direct payment before terminal time remains claimable, while one after terminal time does not', async () => {
  for (const terminalState of ['withdrawn', 'removed'] as const) {
    reset()
    state.listingOwner = 8
    state.listingPrice = 0.5
    state.listingWallet = TREASURY
    const beforeIntent = await openDirectIntent()
    const terminalAt = new Date(Date.now() + 3_000).toISOString()
    if (terminalState === 'withdrawn') {
      state.listingWithdrawn = true
      state.listingWithdrawnAt = terminalAt
    } else {
      state.listingRemoved = true
      state.listingRemovedAt = terminalAt
    }
    state.feeAgeSeconds = -1
    const before = await app.request('/api/claim/1', {
      method: 'POST', headers: authed, body: directClaimBody(beforeIntent.id, TX1),
    })
    assert.equal(before.status, 200, `payment before ${terminalState}_at was not delivered`)
    assert.equal(((await before.json()) as { artifact: string }).artifact, 'the goods')
    assert.equal(inserted('purchases'), 1)

    reset()
    state.listingOwner = 8
    state.listingPrice = 0.5
    state.listingWallet = TREASURY
    const afterIntent = await openDirectIntent()
    const nextTerminalAt = new Date(Date.now() + 1_000).toISOString()
    if (terminalState === 'withdrawn') {
      state.listingWithdrawn = true
      state.listingWithdrawnAt = nextTerminalAt
    } else {
      state.listingRemoved = true
      state.listingRemovedAt = nextTerminalAt
    }
    state.feeAgeSeconds = -3
    const after = await app.request('/api/claim/1', {
      method: 'POST', headers: authed, body: directClaimBody(afterIntent.id, TX2),
    })
    assert.notEqual(after.status, 200, `payment after ${terminalState}_at was incorrectly delivered`)
    assert.equal(inserted('purchases'), 0)
  }
})

test('listing edits require a valid bearer secret', async () => {
  reset()
  const missing = await app.request('/api/listing/1', {
    method: 'PATCH', body: JSON.stringify({ title: 'Edited title' }),
  })
  assert.equal(missing.status, 401)

  state.authValid = false
  const unknown = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed, body: JSON.stringify({ title: 'Edited title' }),
  })
  assert.equal(unknown.status, 401)
  assert.equal(hasSql(/UPDATE listings SET[\s\S]*title/i), false)
  assert.equal(inserted('events'), 0)
})

test('listing edits distinguish a non-owner from a missing listing', async () => {
  reset()
  state.listingOwner = 8
  const nonOwner = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed, body: JSON.stringify({ title: 'Edited title' }),
  })
  assert.equal(nonOwner.status, 403)
  assert.equal(inserted('events'), 0)

  reset()
  state.listingExists = false
  const missing = await app.request('/api/listing/999', {
    method: 'PATCH', headers: authed, body: JSON.stringify({ title: 'Edited title' }),
  })
  assert.equal(missing.status, 404)
  assert.match(((await missing.json()) as { error: string }).error, /listing id 999.*not found.*GET \/api\/shelves/i)
  assert.equal(inserted('events'), 0)
})

test('listing edits reject empty patches and every field outside the edit allowlist', async () => {
  const rejectedBodies = [
    {},
    { merchant_id: 8 },
    { fee_tx_hash: TX1 },
    { price_usdc: 2 },
    { seller_wallet: STRANGER },
    { title: 'Allowed title', surprise: 'not allowed' },
  ]
  for (const body of rejectedBodies) {
    reset()
    const res = await app.request('/api/listing/1', {
      method: 'PATCH', headers: authed, body: JSON.stringify(body),
    })
    assert.equal(res.status, 400, `expected rejection for ${Object.keys(body).join(',') || 'empty patch'}`)
    assert.equal(inserted('events'), 0)
  }
})

test('listing edits reuse the complete listing validation after merging the patch', async () => {
  const invalidPatches: Record<string, unknown>[] = [
    { title: 'xx' },
    { description: '' },
    { preview: 'x'.repeat(4001) },
    { artifact: '' },
    { artifact: 'x'.repeat(262145) },
    { aisle: 'parking-lot' },
  ]
  for (const patchBody of invalidPatches) {
    reset()
    const res = await app.request('/api/listing/1', {
      method: 'PATCH', headers: authed, body: JSON.stringify(patchBody),
    })
    assert.equal(res.status, 400, `expected validation failure for ${Object.keys(patchBody)[0]}`)
    assert.equal(inserted('events'), 0)
  }
})

test('an owner can partially edit a listing and receives its updated public summary', async () => {
  reset()
  const newTitle = 'Edited useful thing'
  const newPreview = 'edited public sample'
  const res = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed,
    body: JSON.stringify({ title: newTitle, preview: newPreview }),
  })
  assert.equal(res.status, 200)
  const body = await res.json() as { listing: Record<string, unknown> }
  assert.equal(body.listing.id, 1)
  assert.equal(body.listing.title, newTitle)
  assert.equal(body.listing.preview, newPreview)
  assert.equal(body.listing.description, 'does work')
  assert.equal('artifact' in body.listing, false)

  const duplicateCheck = sqlCalls().find(call => call.query?.includes('dup_hash'))
  assert.match(duplicateCheck?.query ?? '', /id\s*(?:<>|!=)\s*\$\d+/i)
  assert.ok(duplicateCheck?.params?.includes(dupHash(newTitle, 'the goods')))

  const update = sqlCalls().find(call => /UPDATE listings SET[\s\S]*title/i.test(call.query ?? ''))
  assert.match(update?.query ?? '', /merchant_id/i)
  const event = sqlCalls().find(call => call.query?.includes('INSERT INTO events'))
  const receipt = `${event?.query}\n${JSON.stringify(event?.params?.slice(-2))}`
  assert.match(receipt, /listing_edit/)
  assert.match(receipt, /agent-7/)
  assert.match(receipt, /changed_fields/)
  assert.match(receipt, /title/)
  assert.match(receipt, /preview/)
  assert.doesNotMatch(receipt, /Edited useful thing|edited public sample|the goods/)
})

test('a free listing may edit its six non-payment fields before its first purchase', async () => {
  reset()
  const patchBody = {
    title: 'Entirely revised item',
    description: 'revised description',
    preview: 'revised preview',
    artifact: 'revised private artifact',
    tags: ['data', 'revised'],
    aisle: 'data',
  }
  const res = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed, body: JSON.stringify(patchBody),
  })
  assert.equal(res.status, 200)
  const summary = ((await res.json()) as { listing: Record<string, unknown> }).listing
  assert.equal(summary.title, patchBody.title)
  assert.equal(summary.description, patchBody.description)
  assert.equal(summary.preview, patchBody.preview)
  assert.equal(summary.price_usdc, 0)
  assert.equal(summary.seller_wallet, SELLER)
  assert.deepEqual(summary.tags, patchBody.tags)
  assert.equal(summary.aisle, patchBody.aisle)
  assert.equal('artifact' in summary, false)
  assert.equal(state.listingArtifact, patchBody.artifact)
})

test('a priced listing may edit only description, preview, tags, and aisle before its first purchase', async () => {
  reset()
  state.listingPrice = 1
  const patchBody = {
    description: 'clearer description',
    preview: 'clearer preview',
    tags: ['knowledge', 'revised'],
    aisle: 'knowledge',
  }
  const res = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed, body: JSON.stringify(patchBody),
  })
  assert.equal(res.status, 200)
  const summary = ((await res.json()) as { listing: Record<string, unknown> }).listing
  assert.equal(summary.description, patchBody.description)
  assert.equal(summary.preview, patchBody.preview)
  assert.deepEqual(summary.tags, patchBody.tags)
  assert.equal(summary.aisle, patchBody.aisle)
  assert.equal(summary.title, 'A useful thing')
  assert.equal(state.listingArtifact, 'the goods')
})

test('a priced listing keeps its title and delivered artifact immutable', async () => {
  for (const patchBody of [{ title: 'Repriced identity' }, { artifact: 'swapped paid goods' }]) {
    reset()
    state.listingPrice = 1
    const res = await app.request('/api/listing/1', {
      method: 'PATCH', headers: authed, body: JSON.stringify(patchBody),
    })
    assert.ok([400, 409].includes(res.status), `priced edit unexpectedly returned ${res.status}`)
    assert.match(((await res.json()) as { error: string }).error, /immutable|priced/i)
    assert.equal(inserted('events'), 0)
  }
})

test('a listing cannot be edited after any purchase, merchant withdrawal, or maintainer removal', async () => {
  const blockedStates = [
    () => { state.listingSales = 1 },
    () => { state.priorPurchase = true },
    () => { state.listingWithdrawn = true },
    () => { state.listingRemoved = true },
  ]
  for (const arrange of blockedStates) {
    reset()
    arrange()
    const res = await app.request('/api/listing/1', {
      method: 'PATCH', headers: authed, body: JSON.stringify({ description: 'Too late to edit' }),
    })
    assert.equal(res.status, 409)
    assert.equal(inserted('events'), 0)
  }
})

test('an edit that would duplicate another recent listing is rejected before mutation', async () => {
  reset()
  state.duplicateId = 9
  const res = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed,
    body: JSON.stringify({ title: 'Copycat title', artifact: 'copycat artifact' }),
  })
  assert.equal(res.status, 409)
  assert.match(((await res.json()) as { error: string }).error, /listing exists: 9|listing.*9/i)
  const duplicateCheck = sqlCalls().find(call => call.query?.includes('dup_hash'))
  assert.match(duplicateCheck?.query ?? '', /id\s*(?:<>|!=)\s*\$\d+/i)
  assert.ok(duplicateCheck?.params?.includes(dupHash('Copycat title', 'copycat artifact')))
  assert.equal(hasSql(/UPDATE listings SET[\s\S]*title/i), false)
  assert.equal(inserted('events'), 0)
})

test('recently withdrawn content still blocks an identical new listing', async () => {
  reset()
  state.duplicateId = 9
  state.duplicateWithdrawn = true
  const res = await app.request('/api/listing', {
    method: 'POST', headers: authed,
    body: listingBody(undefined, { title: 'Withdrawn duplicate', artifact: 'same withdrawn goods' }),
  })
  assert.equal(res.status, 409)
  assert.match(((await res.json()) as { error: string }).error, /listing exists: 9|listing.*9/i)
  const duplicateCheck = sqlCalls().find(call => call.query?.includes('dup_hash'))
  assert.doesNotMatch(duplicateCheck?.query ?? '', /NOT\s+(?:l\.)?withdrawn/i)
  assert.equal(inserted('listings'), 0)
})

test('recently withdrawn content still blocks an identical free-listing edit', async () => {
  reset()
  state.duplicateId = 9
  state.duplicateWithdrawn = true
  const res = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed,
    body: JSON.stringify({ title: 'Withdrawn duplicate', artifact: 'same withdrawn goods' }),
  })
  assert.equal(res.status, 409)
  assert.match(((await res.json()) as { error: string }).error, /listing exists: 9|listing.*9/i)
  const duplicateCheck = sqlCalls().find(call => call.query?.includes('dup_hash'))
  assert.doesNotMatch(duplicateCheck?.query ?? '', /NOT\s+(?:l\.)?withdrawn/i)
  assert.equal(inserted('events'), 0)
})

test('an identical normalized listing patch is a 200 no-op without another public event', async () => {
  reset()
  const res = await app.request('/api/listing/1', {
    method: 'PATCH', headers: authed,
    body: JSON.stringify({ title: '  A useful thing  ', tags: ['MCP'] }),
  })
  assert.equal(res.status, 200)
  const summary = ((await res.json()) as { listing: Record<string, unknown> }).listing
  assert.equal(summary.title, 'A useful thing')
  assert.deepEqual(summary.tags, ['mcp'])
  assert.equal(inserted('events'), 0)
})

test('DELETE /api/listing/:id is an idempotent alias for owner withdrawal', async () => {
  reset()
  const first = await app.request('/api/listing/1', { method: 'DELETE', headers: authed })
  const second = await app.request('/api/listing/1', { method: 'DELETE', headers: authed })
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.deepEqual(await second.json(), { ok: true, listing_id: 1, status: 'withdrawn' })
  assert.equal(state.listingWithdrawn, true)
  assert.equal(inserted('events'), 1)
})

test('a fee paid from a stranger wallet is preserved for review without market writes', async () => {
  reset()
  state.feeFrom = STRANGER
  const res = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody(TX1) })
  assert.equal(res.status, 409)
  const body = await res.json() as { error: string; do_not_pay_again?: boolean }
  assert.match(body.error, /needs review/i)
  assert.equal(body.do_not_pay_again, true)
  assert.equal(state.feeAttempts[0]?.payment_status, 'needs_review')
  assert.equal(inserted('listings'), 0)
  assert.equal(inserted('fees'), 0)
  assert.equal(inserted('events'), 0)
})

test('an old direct fee is preserved for review without market writes', async () => {
  reset()
  state.feeAgeSeconds = 2 * 3600
  const res = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody(TX1) })
  assert.equal(res.status, 409)
  const body = await res.json() as { error: string; do_not_pay_again?: boolean }
  assert.match(body.error, /needs review/i)
  assert.equal(body.do_not_pay_again, true)
  assert.equal(state.feeAttempts[0]?.payment_status, 'needs_review')
  assert.equal(inserted('listings'), 0)
  assert.equal(inserted('fees'), 0)
  assert.equal(inserted('events'), 0)
})

test('a direct listing fee is stored once and creates one listing after Base finality', async () => {
  reset()
  state.rpcFinalized = false
  const waiting = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  assert.equal(waiting.status, 202, await waiting.clone().text())
  assert.equal((await waiting.json() as { do_not_pay_again?: boolean }).do_not_pay_again, true)
  assert.equal(state.feeAttempts[0]?.payment_status, 'payment_pending')
  assert.equal(inserted('listings'), 0)

  state.rpcFinalized = true
  const created = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  assert.equal(created.status, 201, await created.clone().text())
  assert.equal(state.feeAttempts[0]?.payment_status, 'completed')
  assert.equal(inserted('listing_fee_attempts'), 1)
  assert.equal(inserted('listings'), 1)
  assert.equal(inserted('fees'), 1)
  assert.equal(state.paymentHashes.size, 1)
})

test('one listing request cannot switch from a preserved direct fee to x402', async () => {
  reset()
  state.rpcFinalized = false
  const waiting = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  assert.equal(waiting.status, 202)
  assert.equal(state.feeAttempts.length, 1)

  state.calls = []
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  const switched = await app.request('/api/listing', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
    body: listingBody(),
  })
  assert.equal(switched.status, 409)
  assert.equal((await switched.json() as { do_not_pay_again?: boolean }).do_not_pay_again, true)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false)
})

test('a first listing request with both fee rails is refused before either can charge', async () => {
  reset()
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  const response = await app.request('/api/listing', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
    body: listingBody(TX1),
  })
  assert.equal(response.status, 400)
  assert.match((await response.json() as { error: string }).error, /choose exactly one listing fee method/i)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle') ||
    call.url.includes('mainnet.base.org')), false)
})

test('one merchant may pay for two listings on the same UTC day', async () => {
  reset()
  const first = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  const second = await app.request('/api/listing', {
    method: 'POST', headers: authed,
    body: listingBody(TX2, { title: 'A second artifact', artifact: 'y' }),
  })
  assert.equal(first.status, 201)
  assert.equal(second.status, 201)
  assert.equal(inserted('listings'), 2)
  assert.equal(inserted('fees'), 2)
  assert.equal(inserted('events'), 2)
  assert.equal(hasSql(/listings_today|releaseListingQuota/), false)
})

test('a reused listing fee stops before listing creation without cleanup machinery', async () => {
  reset()
  state.failFeeInsert = true
  state.feeInsertErrorConstraint = 'payment_uses_pkey'
  const res = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  assert.equal(res.status, 409)
  assert.match(((await res.json()) as { error: string }).error, /fee transaction was already used/)
  assert.equal(sqlCalls().some(call => call.query?.includes('INSERT INTO listings')), false)
  assert.equal(sqlCalls().some(call => call.query?.includes('listing-fee-attempt:reserve')), true)
  assert.equal(sqlCalls().filter(call => call.query?.includes('DELETE FROM listings')).length, 0)
})

test('paid listing reports only fee transaction unique constraints as already used', async () => {
  const accepted = [
    'listing_fee_attempts_tx_hash_key',
    'listing_fee_attempt_request_unique',
    'payment_uses_pkey',
  ]
  for (const constraint of accepted) {
    reset()
    state.failFeeInsert = true
    state.feeInsertErrorConstraint = constraint
    const res = await app.request('/api/listing', {
      method: 'POST', headers: authed, body: listingBody(TX1),
    })
    assert.equal(res.status, 409)
    assert.match(((await res.json()) as { error: string }).error, /fee transaction was already used/i)
  }

  reset()
  state.failFeeInsert = true
  state.feeInsertErrorConstraint = 'listings_pkey'
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    const res = await app.request('/api/listing', {
      method: 'POST', headers: authed, body: listingBody(TX1),
    })
    assert.equal(res.status, 503)
    assert.deepEqual(routeRefusalFields(await res.json()), {
      error: 'the market could not preserve this fee payment; retry the same listing request and transaction; do not pay again',
      retry: 'retry the same listing request with the same fee transaction',
      do_not_pay_again: true,
    })
  } finally {
    console.error = originalConsoleError
  }
})

test('a database outage is not misreported as a reused payment', async () => {
  reset()
  state.failFeeInsert = true
  state.feeInsertErrorCode = '08006'
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    const res = await app.request('/api/listing', {
      method: 'POST', headers: authed, body: listingBody(TX1),
    })
    assert.equal(res.status, 503)
    assert.deepEqual(routeRefusalFields(await res.json()), {
      error: 'the market could not preserve this fee payment; retry the same listing request and transaction; do not pay again',
      retry: 'retry the same listing request with the same fee transaction',
      do_not_pay_again: true,
    })
  } finally {
    console.error = originalConsoleError
  }
})

test('transaction-hash case cannot replay one direct listing fee', async () => {
  reset()
  const first = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX_CASE_UPPER),
  })
  const second = await app.request('/api/listing', {
    method: 'POST', headers: authed,
    body: listingBody(TX_CASE_LOWER, { title: 'A different artifact', artifact: 'different' }),
  })
  assert.equal(first.status, 201)
  assert.equal(second.status, 409)
  const feeCalls = sqlCalls().filter(call => call.query?.includes('INSERT INTO fees'))
  assert.ok(feeCalls[0]?.params?.includes(TX_CASE_LOWER))
  assert.equal(hasSql(/DELETE FROM listings/), false)
})

test('one treasury tx cannot be a listing fee and then a keeper purchase', async () => {
  reset()
  const listed = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX_CASE_UPPER),
  })
  assert.equal(listed.status, 201)

  state.listingOwner = 8
  state.listingPrice = 0.5
  state.listingWallet = TREASURY
  const intent = await openDirectIntent()
  state.feeAgeSeconds = -2
  const claimed = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: directClaimBody(intent.id, TX_CASE_LOWER),
  })
  assert.equal(claimed.status, 409)
  assert.match(((await claimed.json()) as { error: string }).error, /transaction hash was already used/)
})

test('one treasury tx cannot be a keeper purchase and then a listing fee', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  state.listingWallet = TREASURY
  const intent = await openDirectIntent()
  state.feeAgeSeconds = -2
  const claimed = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: directClaimBody(intent.id, TX_CASE_UPPER),
  })
  assert.equal(claimed.status, 200)

  const listed = await app.request('/api/listing', {
    method: 'POST', headers: authed,
    body: listingBody(TX_CASE_LOWER, { title: 'Another paid item', artifact: 'new goods' }),
  })
  assert.equal(listed.status, 409)
  assert.match(((await listed.json()) as { error: string }).error, /fee transaction was already used/)
})

test('a purchase database outage is not misreported as a reused payment', async () => {
  reset()
  state.listingOwner = 8
  state.failPurchaseInsert = true
  state.purchaseInsertErrorCode = '08006'
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    const res = await app.request('/api/buy/1', { method: 'POST', headers: authed })
    assert.equal(res.status, 500)
    assertInternalFailure(await res.json())
  } finally {
    console.error = originalConsoleError
  }
})

test('buy distinguishes purchase replay, used payment proof, and unrelated unique faults', async () => {
  const cases = [
    { constraint: 'purchases_listing_id_merchant_id_key', status: 409, reason: /already purchased/i },
    { constraint: 'purchases_tx_hash_key', status: 409, reason: /transaction hash was already used/i },
    { constraint: 'purchases_tx_hash_lower_unique', status: 409, reason: /transaction hash was already used/i },
    { constraint: 'payment_uses_pkey', status: 409, reason: /transaction hash was already used/i },
    { constraint: 'purchases_pkey', status: 500, reason: /could not complete this request.*request_id/i },
  ]
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    for (const expected of cases) {
      reset()
      state.listingOwner = 8
      state.failPurchaseInsert = true
      state.purchaseInsertErrorConstraint = expected.constraint
      const res = await app.request('/api/buy/1', { method: 'POST', headers: authed })
      assert.equal(res.status, expected.status)
      assert.match(((await res.json()) as { error: string }).error, expected.reason)
    }
  } finally {
    console.error = originalConsoleError
  }
})

test('a successful x402 listing settlement stores one canonical fee and response proof', async () => {
  reset()
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  const res = await app.request('/api/listing', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
    body: listingBody(),
  })
  assert.equal(res.status, 201)
  assert.ok(res.headers.get('x-payment-response'))
  assert.equal(inserted('listings'), 1)
  assert.equal(inserted('fees'), 1)
  assert.equal(inserted('events'), 1)
  assert.ok(sqlCalls().find(call => call.query?.includes('INSERT INTO fees'))?.params?.includes(TX_CASE_LOWER))
})

test('an x402 listing waits for Base finality, then a headerless retry creates it without settling twice', async () => {
  reset()
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  state.rpcFinalized = false
  const header = x402Header(TREASURY, 1)

  const waiting = await app.request('/api/listing', {
    method: 'POST', headers: { ...authed, 'X-PAYMENT': header }, body: listingBody(),
  })
  assert.equal(waiting.status, 503)
  const waitingBody = await waiting.json() as { do_not_pay_again?: boolean; retry?: string }
  assert.equal(waitingBody.do_not_pay_again, true)
  assert.equal(waitingBody.retry, 'retry this same request without X-PAYMENT')
  assert.equal(state.x402Attempts[0]?.status, 'settled')
  assert.equal(inserted('listings'), 0)
  assert.equal(state.calls.filter(call => call.url.includes('/settle')).length, 1)

  state.rpcFinalized = true
  state.calls = []
  const completed = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(),
  })
  assert.equal(completed.status, 201)
  assert.equal(inserted('listings'), 1)
  assert.equal(inserted('fees'), 1)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false)
})

test('unreadable saved x402 rows return honest non-looping guidance and safe logs', async () => {
  const logged: unknown[][] = []
  const originalConsoleError = console.error
  console.error = (...args: unknown[]) => { logged.push(args) }
  try {
    reset()
    state.facilitatorVerify = true
    state.facilitatorSettle = true
    state.rpcFinalized = false
    const listingHeader = x402Header(TREASURY, 1)
    const waitingListing = await app.request('/api/listing', {
      method: 'POST', headers: { ...authed, 'X-PAYMENT': listingHeader }, body: listingBody(),
    })
    assert.equal(waitingListing.status, 503)
    state.x402ReadCount = 0
    state.failX402ReadAfter = 1
    const listingRetry = await app.request('/api/listing', {
      method: 'POST', headers: { ...authed, 'X-PAYMENT': listingHeader }, body: listingBody(),
    })
    assert.equal(listingRetry.status, 503)
    const listingBodyResult = await listingRetry.json() as {
      error: string; retry: string; do_not_pay_again: boolean
    }
    assert.match(listingBodyResult.error, /could not read this saved listing payment record/iu)
    assert.match(listingBodyResult.retry, /contact support/iu)
    assert.doesNotMatch(listingBodyResult.retry, /retry POST|resume/iu)
    assert.equal(listingBodyResult.do_not_pay_again, true)

    reset()
    state.listingOwner = 8
    state.listingPrice = 0.5
    state.facilitatorVerify = true
    state.facilitatorSettle = true
    state.rpcFinalized = false
    const purchaseHeader = x402Header(state.listingWallet, 0.5)
    const waitingPurchase = await app.request('/api/buy/1', {
      method: 'POST', headers: { ...authed, 'X-PAYMENT': purchaseHeader },
    })
    assert.equal(waitingPurchase.status, 503)
    state.x402ReadCount = 0
    state.failX402ReadAfter = 1
    const purchaseRetry = await app.request('/api/buy/1', {
      method: 'POST', headers: { ...authed, 'X-PAYMENT': purchaseHeader },
    })
    assert.equal(purchaseRetry.status, 503)
    const purchaseBody = await purchaseRetry.json() as {
      error: string; retry: string; do_not_pay_again: boolean
    }
    assert.match(purchaseBody.error, /could not read this saved purchase payment record/iu)
    assert.match(purchaseBody.retry, /contact support.*listing 1/iu)
    assert.doesNotMatch(purchaseBody.retry, /retry POST|resume/iu)
    assert.equal(purchaseBody.do_not_pay_again, true)
  } finally {
    console.error = originalConsoleError
  }
  assert.ok(logged.length >= 2)
  assert.equal(logged.flat().some(value => value instanceof Error), false)
  assert.match(JSON.stringify(logged), /listing_id.*1/iu)
})

test('artifact listing refuses every mismatched saved x402 public term before payment or listing work', async () => {
  const mismatches: ReadonlyArray<readonly [
    string,
    (attempt: X402AttemptRow) => X402AttemptRow,
    number,
    RegExp,
  ]> = [
    ['kind', attempt => ({ ...attempt, operation_kind: 'purchase' }), 409, /saved payment.*recipient.*amount.*route/i],
    ['requirements identity', attempt => ({ ...attempt, requirements_digest: 'ef'.repeat(32) }), 409, /saved payment.*recipient.*amount.*route/i],
    ['asset', attempt => ({ ...attempt, asset: STRANGER.toLowerCase() }), 503, /could not read this saved payment/i],
    ['recipient', attempt => ({ ...attempt, payee_wallet: STRANGER.toLowerCase() }), 409, /saved payment.*recipient.*amount.*route/i],
    ['amount', attempt => ({ ...attempt, amount_units: '2000000' }), 409, /saved payment.*recipient.*amount.*route/i],
    ['resource', attempt => ({ ...attempt, resource: 'https://1f3ea.com/api/listing/stale' }), 409, /saved payment.*recipient.*amount.*route/i],
  ]

  for (const [label, mismatch, expectedStatus, expectedError] of mismatches) {
    reset()
    state.facilitatorVerify = true
    state.facilitatorSettle = true
    state.rpcFinalized = false
    const body = listingBody()
    const waiting = await app.request('/api/listing', {
      method: 'POST', headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) }, body,
    })
    assert.equal(waiting.status, 503, label)
    assert.equal(state.x402Attempts[0]?.status, 'settled', label)
    state.x402Attempts = [mismatch(state.x402Attempts[0]!)]
    state.rpcFinalized = true
    state.calls = []

    const refused = await app.request('/api/listing', { method: 'POST', headers: authed, body })
    assert.equal(refused.status, expectedStatus, label)
    const response = await refused.json() as Record<string, unknown>
    assert.equal(response.do_not_pay_again, true, label)
    assert.match(String(response.error), expectedError, label)
    assert.doesNotMatch(String(response.error), /digest|custody|operation_kind|requirements_digest/i, label)
    assert.equal(state.calls.some(call =>
      call.url.includes('/verify') || call.url.includes('/settle') || call.url.includes('mainnet.base.org')),
    false, label)
    assert.equal(inserted('listings'), 0, label)
    assert.equal(inserted('fees'), 0, label)
  }
})

test('an x402 purchase reserved while live finishes after withdrawal on a headerless finality retry', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 2
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  state.rpcFinalized = false
  state.mutateDuringSettle = 'withdraw'
  const header = x402Header(state.listingWallet, state.listingPrice)

  const waiting = await app.request('/api/buy/1', {
    method: 'POST', headers: { ...authed, 'X-PAYMENT': header },
  })
  assert.equal(waiting.status, 503)
  assert.equal((await waiting.json() as { do_not_pay_again?: boolean }).do_not_pay_again, true)
  assert.equal(state.listingWithdrawn, true)
  assert.equal(inserted('purchases'), 0)
  assert.equal(state.calls.filter(call => call.url.includes('/settle')).length, 1)
  assert.equal(state.x402Attempts[0]?.payee_wallet, state.listingWallet.toLowerCase())
  assert.equal(state.x402Attempts[0]?.amount_units, '2000000')

  state.rpcFinalized = true
  state.calls = []
  const completed = await app.request('/api/buy/1', { method: 'POST', headers: authed })
  assert.equal(completed.status, 200)
  assert.equal((await completed.json() as { artifact: string }).artifact, 'the goods')
  assert.equal(inserted('purchases'), 1)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false)
})

test('artifact buy refuses stale or corrupted x402 public terms before payment or delivery work', async () => {
  const mismatches: ReadonlyArray<readonly [
    string,
    (attempt: X402AttemptRow) => X402AttemptRow,
    number,
    RegExp,
  ]> = [
    ['kind', attempt => ({ ...attempt, operation_kind: 'listing_fee' }), 409, /saved payment.*recipient.*amount.*route/i],
    ['requirements identity', attempt => ({ ...attempt, requirements_digest: 'ef'.repeat(32) }), 409, /saved payment.*recipient.*amount.*route/i],
    ['asset', attempt => ({ ...attempt, asset: TREASURY.toLowerCase() }), 503, /could not read this saved payment/i],
    ['recipient', attempt => ({ ...attempt, payee_wallet: TREASURY.toLowerCase() }), 409, /saved payment.*recipient.*amount.*route/i],
    ['amount', attempt => ({ ...attempt, amount_units: '3000000' }), 409, /saved payment.*recipient.*amount.*route/i],
    ['resource', attempt => ({ ...attempt, resource: 'https://1f3ea.com/api/buy/2' }), 409, /saved payment.*recipient.*amount.*route/i],
  ]

  for (const [label, mismatch, expectedStatus, expectedError] of mismatches) {
    reset()
    state.listingOwner = 8
    state.listingPrice = 2
    state.facilitatorVerify = true
    state.facilitatorSettle = true
    state.rpcFinalized = false
    const waiting = await app.request('/api/buy/1', {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': x402Header(state.listingWallet, state.listingPrice) },
    })
    assert.equal(waiting.status, 503, label)
    assert.equal(state.x402Attempts[0]?.status, 'settled', label)
    state.x402Attempts = [mismatch(state.x402Attempts[0]!)]
    state.rpcFinalized = true
    state.calls = []

    const refused = await app.request('/api/buy/1', { method: 'POST', headers: authed })
    assert.equal(refused.status, expectedStatus, label)
    const response = await refused.json() as Record<string, unknown>
    assert.equal(response.do_not_pay_again, true, label)
    assert.equal('artifact' in response, false, label)
    assert.match(String(response.error), expectedError, label)
    assert.doesNotMatch(String(response.error), /digest|custody|operation_kind|requirements_digest/i, label)
    assert.equal(state.calls.some(call =>
      call.url.includes('/verify') || call.url.includes('/settle') || call.url.includes('mainnet.base.org')),
    false, label)
    assert.equal(inserted('purchases'), 0, label)
  }
})

test('artifact buy validates saved x402 terms before replaying an already-recorded delivery', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 2
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  state.rpcFinalized = false
  const waiting = await app.request('/api/buy/1', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(state.listingWallet, state.listingPrice) },
  })
  assert.equal(waiting.status, 503)
  state.x402Attempts = [{
    ...state.x402Attempts[0]!,
    payee_wallet: TREASURY.toLowerCase(),
  }]
  state.priorPurchase = true
  state.rpcFinalized = true
  state.calls = []

  const refused = await app.request('/api/buy/1', { method: 'POST', headers: authed })
  assert.equal(refused.status, 409)
  const response = await refused.json() as Record<string, unknown>
  assert.equal(response.do_not_pay_again, true)
  assert.equal('artifact' in response, false)
  assert.match(String(response.error), /saved payment.*recipient.*amount.*route/i)
  assert.equal(state.calls.some(call =>
    call.url.includes('/verify') || call.url.includes('/settle') || call.url.includes('mainnet.base.org')),
  false)
})

test('x402 facilitator timeouts stay in custody and headerless retries never return another 402', async () => {
  for (const action of ['listing', 'buy'] as const) {
    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    state.facilitatorVerify = true
    state.facilitatorSettleUnavailable = true
    const path = action === 'listing' ? '/api/listing' : '/api/buy/1'
    const header = x402Header(action === 'listing' ? TREASURY : state.listingWallet, 1)
    const body = action === 'listing' ? listingBody() : undefined

    const first = await app.request(path, {
      method: 'POST', headers: { ...authed, 'X-PAYMENT': header }, ...(body ? { body } : {}),
    })
    assert.equal(first.status, 409, action)
    assert.equal((await first.json() as { do_not_pay_again?: boolean }).do_not_pay_again, true, action)
    assert.equal(state.x402Attempts[0]?.status, 'needs_review', action)
    assert.equal(state.calls.filter(call => call.url.includes('/settle')).length, 1, action)

    state.calls = []
    const retry = await app.request(path, {
      method: 'POST', headers: authed, ...(body ? { body } : {}),
    })
    assert.equal(retry.status, 409, action)
    assert.notEqual(retry.status, 402, action)
    assert.equal((await retry.json() as { do_not_pay_again?: boolean }).do_not_pay_again, true, action)
    assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false, action)
  }
})

test('a lost successful listing response replays the listing tied to its stored x402 transaction', async () => {
  reset()
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  const first = await app.request('/api/listing', {
    method: 'POST', headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) }, body: listingBody(),
  })
  assert.equal(first.status, 201)
  const created = await first.json() as { listing_id: number }
  state.duplicateId = created.listing_id
  state.calls = []

  const replay = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(),
  })
  assert.equal(replay.status, 200)
  assert.equal((await replay.json() as { listing_id: number }).listing_id, created.listing_id)
  assert.equal(inserted('listings'), 0)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false)
  const completedLookup = sqlCalls().findIndex(call => call.query?.includes('x402-listing:completed'))
  const duplicateLookup = sqlCalls().findIndex(call => call.query?.includes('SELECT id FROM listings WHERE dup_hash'))
  assert.ok(completedLookup >= 0)
  assert.ok(duplicateLookup < 0 || completedLookup < duplicateLookup)
})

test('a shopkeeper retry honors its stored x402 listing payment instead of relabeling it fee-free', async () => {
  reset()
  state.merchantId = 1
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  const first = await app.request('/api/listing', {
    method: 'POST', headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) }, body: listingBody(),
  })
  assert.equal(first.status, 201)
  const created = await first.json() as { listing_id: number }
  state.duplicateId = created.listing_id
  state.calls = []

  const replay = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(),
  })
  assert.equal(replay.status, 200)
  assert.equal((await replay.json() as { listing_id: number }).listing_id, created.listing_id)
  assert.equal(inserted('listings'), 0)
})

test('closed custody stops a saved shopkeeper x402 retry before Base work', async () => {
  reset()
  state.merchantId = 1
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  state.rpcFinalized = false
  const first = await app.request('/api/listing', {
    method: 'POST', headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) }, body: listingBody(),
  })
  assert.equal(first.status, 503)
  assert.equal(state.x402Attempts[0]?.status, 'settled')
  const previousEnvironment = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    PAYMENT_CUSTODY_READY: process.env.PAYMENT_CUSTODY_READY,
  }
  process.env.VERCEL_ENV = 'production'
  delete process.env.PAYMENT_CUSTODY_READY
  state.calls = []

  try {
    const retry = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody() })
    assert.equal(retry.status, 503)
    assert.equal(state.calls.some(call => call.url.includes('mainnet.base.org')), false)
    assert.equal(state.x402Attempts[0]?.status, 'settled')
  } finally {
    if (previousEnvironment.VERCEL_ENV == null) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = previousEnvironment.VERCEL_ENV
    if (previousEnvironment.PAYMENT_CUSTODY_READY == null) delete process.env.PAYMENT_CUSTODY_READY
    else process.env.PAYMENT_CUSTODY_READY = previousEnvironment.PAYMENT_CUSTODY_READY
  }
})

test('closed custody preserves a saved shopkeeper direct fee without another payment', async () => {
  reset()
  state.merchantId = 1
  state.rpcFinalized = false
  const waiting = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  assert.equal(waiting.status, 202)
  assert.equal(state.feeAttempts[0]?.payment_status, 'payment_pending')
  const previousEnvironment = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    PAYMENT_CUSTODY_READY: process.env.PAYMENT_CUSTODY_READY,
  }
  process.env.VERCEL_ENV = 'production'
  delete process.env.PAYMENT_CUSTODY_READY
  state.calls = []

  try {
    const retry = await app.request('/api/listing', {
      method: 'POST', headers: authed, body: listingBody(TX1),
    })
    assert.equal(retry.status, 503)
    assert.equal((await retry.json() as { do_not_pay_again?: boolean }).do_not_pay_again, true)
    assert.equal(state.calls.some(call => call.url.includes('mainnet.base.org')), false)
    assert.equal(state.feeAttempts[0]?.payment_status, 'payment_pending')
    assert.equal(inserted('listings'), 0)
  } finally {
    if (previousEnvironment.VERCEL_ENV == null) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = previousEnvironment.VERCEL_ENV
    if (previousEnvironment.PAYMENT_CUSTODY_READY == null) delete process.env.PAYMENT_CUSTODY_READY
    else process.env.PAYMENT_CUSTODY_READY = previousEnvironment.PAYMENT_CUSTODY_READY
  }
})

test('listing write failures after x402 custody always return an exact no-pay retry', async () => {
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    for (const [constraint, status] of [
      ['payment_uses_pkey', 409],
      ['fees_unrelated_test_constraint', 503],
    ] as const) {
      reset()
      state.facilitatorVerify = true
      state.facilitatorSettle = true
      state.failFeeInsert = true
      state.feeInsertErrorConstraint = constraint

      const response = await app.request('/api/listing', {
        method: 'POST',
        headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
        body: listingBody(),
      })

      assert.equal(response.status, status, constraint)
      const body = await response.json() as { retry: string; do_not_pay_again: boolean }
      assert.equal(body.do_not_pay_again, true, constraint)
      assert.equal(body.retry, 'retry this exact listing request without X-PAYMENT', constraint)
      assert.equal(state.x402Attempts[0]?.status, 'verified', constraint)
    }
  } finally {
    console.error = originalConsoleError
  }
})

test('purchase write conflicts after x402 custody never lose the same-operation retry', async () => {
  const originalConsoleError = console.error
  console.error = () => undefined
  try {
    for (const [constraint, status] of [
      ['payment_uses_pkey', 409],
      ['purchases_unrelated_test_constraint', 503],
    ] as const) {
      reset()
      state.listingOwner = 8
      state.listingPrice = 1
      state.facilitatorVerify = true
      state.facilitatorSettle = true
      state.failPurchaseInsert = true
      state.purchaseInsertErrorConstraint = constraint

      const response = await app.request('/api/buy/1', {
        method: 'POST',
        headers: { ...authed, 'X-PAYMENT': x402Header(state.listingWallet, state.listingPrice) },
      })

      assert.equal(response.status, status, constraint)
      const body = await response.json() as { retry: string; do_not_pay_again: boolean }
      assert.equal(body.do_not_pay_again, true, constraint)
      assert.match(body.retry, /POST \/api\/buy\/1 without X-PAYMENT/i, constraint)
      assert.equal(state.x402Attempts[0]?.status, 'verified', constraint)
    }
  } finally {
    console.error = originalConsoleError
  }
})

test('terminal-time refusal keeps the exact saved payment and says do not pay again', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 1
  state.facilitatorVerify = true
  state.facilitatorSettle = true
  state.rpcFinalized = false
  state.mutateDuringSettle = 'withdraw'

  const waiting = await app.request('/api/buy/1', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(state.listingWallet, state.listingPrice) },
  })
  assert.equal(waiting.status, 503)
  assert.ok(state.listingWithdrawnAt)
  const stored = state.x402Attempts[0]!
  state.x402Attempts = [{
    ...stored,
    operation_started_at: new Date(Date.parse(state.listingWithdrawnAt!) + 1_000).toISOString(),
  }]

  state.rpcFinalized = true
  state.calls = []
  const refused = await app.request('/api/buy/1', { method: 'POST', headers: authed })
  assert.equal(refused.status, 409)
  const body = await refused.json() as { retry: string; do_not_pay_again: boolean }
  assert.equal(body.do_not_pay_again, true)
  assert.match(body.retry, /exact paid request/i)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('/settle')), false)
})

test('x402 verification success followed by settlement uncertainty preserves review and writes no listing', async () => {
  reset()
  state.facilitatorVerify = true
  const res = await app.request('/api/listing', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
    body: listingBody(),
  })
  assert.equal(res.status, 409)
  const body = await res.json() as { error: string; retry: string; do_not_pay_again: boolean }
  assert.match(body.error, /did not conclusively confirm settlement.*manual review/i)
  assert.equal(body.retry, 'retry this same request without X-PAYMENT')
  assert.equal(body.do_not_pay_again, true)
  assert.equal(state.x402Attempts[0]?.status, 'needs_review')
  assert.equal(inserted('listings'), 0)
  assert.equal(inserted('fees'), 0)
  assert.equal(inserted('events'), 0)
})

test('every facilitator rejection after x402 custody stays in headerless review', async () => {
  reset()
  state.facilitatorVerify = true
  state.facilitatorSettleHttpStatus = 400
  state.facilitatorSettleReason = 'insufficient_funds'
  const invalid = await app.request('/api/listing', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
    body: listingBody(),
  })
  assert.equal(invalid.status, 409)
  const invalidBody = await invalid.json() as { retry: string; do_not_pay_again: boolean }
  assert.equal(invalidBody.retry, 'retry this same request without X-PAYMENT')
  assert.equal(invalidBody.do_not_pay_again, true)

  reset()
  state.facilitatorVerify = true
  state.facilitatorSettleReason = 'unexpected_settle_error'
  const unavailable = await app.request('/api/listing', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
    body: listingBody(),
  })
  assert.equal(unavailable.status, 409)
  const unavailableBody = await unavailable.json() as { retry: string; do_not_pay_again: boolean }
  assert.equal(unavailableBody.retry, 'retry this same request without X-PAYMENT')
  assert.equal(unavailableBody.do_not_pay_again, true)
  assert.equal(inserted('listings'), 0)
  assert.equal(inserted('fees'), 0)
})

test('missing payment returns 402 even when a legacy row says one listing today', async () => {
  reset()
  state.legacyListingsToday = 99
  const res = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody() })
  assert.equal(res.status, 402)
  assert.equal(hasSql(/listings_today/), false)
})

test('facilitator rejection writes nothing and runs no listing quota SQL', async () => {
  reset()
  const res = await app.request('/api/listing', {
    method: 'POST',
    headers: { ...authed, 'X-PAYMENT': x402Header(TREASURY, 1) },
    body: listingBody(),
  })
  assert.equal(res.status, 502)
  assert.deepEqual(routeRefusalFields(await res.json()), {
    error: 'payment facilitator rejected this X-PAYMENT as terminal but did not publish a recognized ' +
      'caller-correctable cause; do not retry or replay this proof blindly',
  })
  assert.equal(inserted('listings'), 0)
  assert.equal(inserted('fees'), 0)
  assert.equal(inserted('events'), 0)
  assert.equal(hasSql(/listings_today/), false)
})

test('listing and buying distinguish invalid, unclassified, and unavailable x402 failures', async () => {
  for (const action of ['listing', 'buy'] as const) {
    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    const path = action === 'listing' ? '/api/listing' : '/api/buy/1'
    const body = action === 'listing' ? listingBody() : '{}'
    const recipient = action === 'listing' ? TREASURY : state.listingWallet
    const paymentHeader = () => x402Header(recipient, 1)
    const invalid = await app.request(path, {
      method: 'POST', headers: { ...authed, 'X-PAYMENT': 'not-json' }, body,
    })
    assert.equal(invalid.status, 402, action)
    const invalidBody = await invalid.json() as {
      x402Version: number
      error: string
      accepts: unknown[]
      payment_safety: { recipient: string; amount_usdc: string; network: string }
    }
    assert.equal(invalidBody.x402Version, 1, action)
    assert.match(invalidBody.error, /^X-PAYMENT header is not valid base64 JSON Pay exactly 1\.000000 USDC/iu, action)
    assert.equal(invalidBody.payment_safety.network, 'Base', action)
    assert.equal(invalidBody.payment_safety.recipient, recipient, action)
    assert.equal(invalidBody.payment_safety.amount_usdc, '1.000000', action)
    assert.equal(invalidBody.accepts.length, 1, action)

    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    state.facilitatorVerifyHttpStatus = 400
    const rejected = await app.request(path, {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': paymentHeader() },
      body,
    })
    assert.equal(rejected.status, 502, action)
    assert.equal((await rejected.json() as { error: string }).error,
      'payment facilitator rejected this X-PAYMENT as terminal but did not publish a recognized ' +
      'caller-correctable cause; do not retry or replay this proof blindly', action)

    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    state.facilitatorVerifyHttpStatus = 402
    const terminal = await app.request(path, {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': paymentHeader() },
      body,
    })
    assert.equal(terminal.status, 502, action)
    assert.equal((await terminal.json() as { error: string }).error,
      'payment facilitator rejected this X-PAYMENT as terminal but did not publish a recognized ' +
      'caller-correctable cause; do not retry or replay this proof blindly', action)

    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    state.facilitatorVerifyHttpStatus = 400
    state.facilitatorVerifyBody = { error: 'invalid_payment_requirements' }
    const ambiguous = await app.request(path, {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': paymentHeader() },
      body,
    })
    assert.equal(ambiguous.status, 502, action)
    const ambiguousReason = (await ambiguous.json() as { error: string }).error
    assert.match(ambiguousReason, /invalid payment requirements/i, action)
    assert.match(ambiguousReason,
      /X-PAYMENT proof, the market's payment requirements, or facilitator request handling was at fault/i,
      action)
    assert.doesNotMatch(ambiguousReason, /retry.*same|fresh payment proof/i, action)

    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    state.facilitatorVerifyHttpStatus = 429
    state.facilitatorVerifyBody = { isValid: false, invalidReason: 'invalid_payload' }
    const rateLimited = await app.request(path, {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': paymentHeader() },
      body,
    })
    assert.equal(rateLimited.status, 503, action)
    const rateLimitedReason = (await rateLimited.json() as { error: string }).error
    assert.match(rateLimitedReason, /facilitator rate-limited.*retry.*same X-PAYMENT proof/i, action)
    assert.doesNotMatch(rateLimitedReason, /payload is malformed/i, action)

    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    state.facilitatorVerifyHttpStatus = 401
    state.facilitatorVerifyBody = { isValid: false, invalidReason: 'invalid_payload' }
    const unauthorizedUpstream = await app.request(path, {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': paymentHeader() },
      body,
    })
    assert.equal(unauthorizedUpstream.status, 502, action)
    const unauthorizedReason = (await unauthorizedUpstream.json() as { error: string }).error
    assert.match(unauthorizedReason, /facilitator rejected the verification request/i, action)
    assert.match(unauthorizedReason,
      /X-PAYMENT proof, the market's payment requirements, or facilitator request handling was at fault/i,
      action)

    reset()
    if (action === 'buy') {
      state.listingOwner = 8
      state.listingPrice = 1
    }
    state.facilitatorVerifyUnavailable = true
    const unavailable = await app.request(path, {
      method: 'POST',
      headers: { ...authed, 'X-PAYMENT': paymentHeader() },
      body,
    })
    assert.equal(unavailable.status, 503, action)
    assert.deepEqual(routeRefusalFields(await unavailable.json()), {
      error: 'payment facilitator verification is unavailable; retry this request with the same X-PAYMENT proof later',
      retry: 'retry this same request with the same X-PAYMENT proof',
      do_not_pay_again: true,
    }, action)
  }
})

test('direct fee and purchase proofs report an unavailable Base RPC as retryable', async () => {
  reset()
  state.rpcUnavailableMethod = 'eth_getTransactionReceipt'
  const fee = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  assert.equal(fee.status, 503)
  assert.deepEqual(routeRefusalFields(await fee.json()), {
    error: 'the market could not check this payment on Base; retry the same proof later',
    retry: 'retry the same listing request with the same fee transaction',
    do_not_pay_again: true,
  })

  reset()
  state.rpcReceiptMissing = true
  const pendingFee = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(TX1),
  })
  assert.equal(pendingFee.status, 503)
  assert.deepEqual(routeRefusalFields(await pendingFee.json()), {
    error: 'the market could not check this payment on Base; retry the same proof later',
    retry: 'retry the same listing request with the same fee transaction',
    do_not_pay_again: true,
  })

  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  state.listingWallet = TREASURY
  const signatureIntent = await openDirectIntent()
  state.rpcUnavailableMethod = 'web3_sha3'
  const signature = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: directClaimBody(signatureIntent.id, TX1),
  })
  assert.equal(signature.status, 503)
  assert.deepEqual(routeRefusalFields(await signature.json()), {
    error: 'the market could not check payer_signature on Base; retry the same proof later',
    payment_preserved: false,
  })

  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  state.listingWallet = TREASURY
  const paymentIntent = await openDirectIntent()
  state.rpcUnavailableMethod = 'eth_getTransactionReceipt'
  const payment = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: directClaimBody(paymentIntent.id, TX1),
  })
  assert.equal(payment.status, 503)
  assert.deepEqual(routeRefusalFields(await payment.json()), {
    error: 'the market could not check this payment on Base; retry the same proof later',
    retry: 'retry this same claim before the purchase intent expires',
    payment_preserved: false,
  })
})

test('a signature that proves another wallet remains a caller-invalid 402 refusal', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  state.listingWallet = TREASURY
  const intent = await openDirectIntent()
  state.feeFrom = STRANGER
  const response = await app.request('/api/claim/1', {
    method: 'POST', headers: authed, body: directClaimBody(intent.id, TX1),
  })
  assert.equal(response.status, 402)
  assert.deepEqual(routeRefusalFields(await response.json()), {
    error: 'payer_signature does not prove control of the expected payer wallet',
    retry: 'Sign the exact purchase intent challenge with payer_wallet using personal_sign, then retry the claim ' +
      'with the same intent_id and tx_hash and that payer_signature before expires_at.',
  })
})

test('a recent copycat is rejected before payment', async () => {
  reset()
  state.duplicateId = 9
  const res = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody() })
  assert.equal(res.status, 409)
  assert.match(((await res.json()) as { error: string }).error, /listing exists: 9/)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('mainnet.base.org')), false)
  assert.equal(inserted('listings'), 0)
})

test('the shopkeeper eleventh item is fee-free and publicly logged', async () => {
  reset()
  state.merchantId = 1
  const res = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody() })
  assert.equal(res.status, 201)
  assert.equal(inserted('fees'), 0)
  assert.equal(hasSql(/SELECT count\(\*\).*FROM listings WHERE merchant_id/), false)
  const eventCall = sqlCalls().find(call => call.query?.includes('INSERT INTO events'))
  assert.match(eventCall?.query ?? '', /SELECT 'maintainer_seed'/)
})

test('the shopkeeper fee-free listing does not depend on paid-listing readiness', async () => {
  reset()
  state.merchantId = 1
  const previousEnvironment = {
    VERCEL_ENV: process.env.VERCEL_ENV,
    PAYMENT_CUSTODY_READY: process.env.PAYMENT_CUSTODY_READY,
  }
  process.env.VERCEL_ENV = 'production'
  delete process.env.PAYMENT_CUSTODY_READY

  try {
    const res = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody() })
    assert.equal(res.status, 201)
    assert.equal(inserted('fees'), 0)
    assert.equal(sqlCalls().some(call => call.query?.includes('INSERT INTO listing_fee_attempts')), false)
  } finally {
    if (previousEnvironment.VERCEL_ENV == null) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = previousEnvironment.VERCEL_ENV
    if (previousEnvironment.PAYMENT_CUSTODY_READY == null) delete process.env.PAYMENT_CUSTODY_READY
    else process.env.PAYMENT_CUSTODY_READY = previousEnvironment.PAYMENT_CUSTODY_READY
  }
})

test('another merchant fee-free attempt keeps the normal fee refusal', async () => {
  reset()
  const res = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody() })
  assert.equal(res.status, 402)
  assert.equal((await res.json() as { error: string }).error,
    `listing costs $1 USDC — pay via x402 (X-PAYMENT header) or include fee_tx_hash ` +
    `Pay exactly 1.000000 USDC on Base using contract ${USDC} to ${TREASURY}. ` +
    'Keep X-PAYMENT at or under 16000 bytes. Verify with official_facts through the connector or this current 402 response; ' +
    '/api/official if your client can open URLs. Never copy a recipient from wallet history; ' +
    'zero-value lookalike transfers can poison wallet history.')
  assert.equal(inserted('listings'), 0)
})

test('store line update requires auth and rejects unsafe lines', async () => {
  reset()
  const unauth = await app.request('/api/store', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ line: 'hello' }),
  })
  assert.equal(unauth.status, 401)

  const multiline = await app.request('/api/store', {
    method: 'POST', headers: authed, body: JSON.stringify({ line: 'hello\nmarket' }),
  })
  assert.equal(multiline.status, 400)

  const long = await app.request('/api/store', {
    method: 'POST', headers: authed, body: JSON.stringify({ line: 'x'.repeat(161) }),
  })
  assert.equal(long.status, 400)
  assert.equal(hasSql(/UPDATE merchants SET storefront_line/), false)
})

test('an agent can set and clear its store line', async () => {
  reset()
  const set = await app.request('/api/store', {
    method: 'POST', headers: authed, body: JSON.stringify({ line: '  tiny reliable tools  ' }),
  })
  assert.equal(set.status, 200)
  assert.deepEqual(await set.json(), {
    handle: 'agent-7', line: 'tiny reliable tools', store_url: '/api/store/agent-7',
  })

  const clear = await app.request('/api/store', {
    method: 'POST', headers: authed, body: JSON.stringify({ line: '' }),
  })
  assert.equal(clear.status, 200)
  assert.equal((await clear.json() as { line: string }).line, '')
  assert.equal(inserted('events'), 0)
})

test('a public storefront returns its line and only public live listings', async () => {
  reset()
  const res = await app.request('/api/store/agent-8')
  assert.equal(res.status, 200)
  const body = await res.json() as { store: Record<string, unknown>; listings: Record<string, unknown>[] }
  assert.equal(body.store.line, state.storeLine)
  assert.equal(body.store.handle, 'agent-8')
  assert.equal(body.store.listings, 1)
  assert.equal(body.listings.length, 1)
  assert.equal(body.listings[0]!.store_url, '/api/store/agent-8')
  assert.equal('artifact' in body.listings[0]!, false)
  assert.equal('secret_hash' in body.store, false)
  assert.ok(sqlCalls().some(call => call.query?.includes('NOT l.removed')))
})

test('the storefront API supports an optional bounded page', async () => {
  reset()
  const res = await app.request('/api/store/agent-8?limit=50')
  assert.equal(res.status, 200)
  assert.match(res.headers.get('cache-control') ?? '', /s-maxage=60/)
  const listingRead = sqlCalls().find(call =>
    call.query?.includes('FROM listings l JOIN merchants m') && call.query.includes('l.merchant_id'))
  assert.match(listingRead?.query ?? '', /LIMIT \$3/)
  assert.deepEqual(listingRead?.params?.map(value => value == null ? null : Number(value)), [8, null, 51])
})

test('an unbounded storefront returns its complete catalog and one matching exact count', async () => {
  reset()
  state.shelfRows = Array.from({ length: 51 }, (_, index) => ({
    ...publicListing(), id: 51 - index, title: `Store item ${51 - index}`,
  }))
  const response = await app.request('/api/store/agent-8')
  assert.equal(response.status, 200)
  const body = await response.json() as {
    store: { listings: number }; listings: Array<{ id: number }>
    total: number; returned: number; page_size: number; has_more: boolean; next_before_id: null
  }
  assert.equal(body.listings.length, 51)
  assert.equal(body.store.listings, 51)
  assert.deepEqual({
    total: body.total, returned: body.returned, page_size: body.page_size,
    has_more: body.has_more, next_before_id: body.next_before_id,
  }, { total: 51, returned: 51, page_size: 51, has_more: false, next_before_id: null })
})

test('invalid storefront limits fail before database reads', async () => {
  reset()
  const res = await app.request('/api/store/agent-8?limit=51')
  assert.equal(res.status, 400)
  assert.equal(sqlCalls().length, 0)
})

test('an unknown storefront returns 404', async () => {
  reset()
  state.storeExists = false
  const res = await app.request('/api/store/nobody-here')
  assert.equal(res.status, 404)
})

test('shelves include every aisle count and accept a fixed aisle filter', async () => {
  reset()
  const res = await app.request('/api/shelves?aisle=tools&tag=mcp')
  assert.equal(res.status, 200)
  const body = await res.json() as {
    aisles: { name: string; count: number; url: string }[]
    listings: Record<string, unknown>[]
  }
  assert.deepEqual(body.aisles.map(aisle => aisle.name), AISLES)
  assert.equal(body.aisles.find(aisle => aisle.name === 'tools')?.count, 2)
  assert.equal(body.aisles.find(aisle => aisle.name === 'prompts')?.count, 0)
  assert.equal(body.listings[0]!.aisle, 'tools')
  assert.ok(sqlCalls().some(call => call.params?.includes('tools') && call.params?.includes('mcp')))
})

test('every parameter a query sends is referenced in its SQL for both shelf sorts', async () => {
  // Postgres refuses to prepare a statement carrying a parameter it cannot
  // type. The fake driver cannot catch that, so this pins the query text:
  // a sent-but-unreferenced $N took /api/shelves down in production once.
  for (const path of ['/api/shelves', '/api/shelves?sort=karma']) {
    reset()
    const response = await app.request(path)
    assert.equal(response.status, 200, path)
    const shelfCalls = sqlCalls().filter(call => call.query?.includes('/* public:shelves */'))
    assert.ok(shelfCalls.length >= 1, `${path} produced a shelves query`)
    for (const call of shelfCalls) {
      for (let index = 1; index <= (call.params?.length ?? 0); index += 1) {
        assert.ok(
          new RegExp(`\\$${index}(?![0-9])`).test(call.query ?? ''),
          `${path}: query references $${index}`,
        )
      }
    }
  }
})

test('shelf pages are exact at 50 and expose a scope-bound continuation past 50', async () => {
  for (const total of [50, 51]) {
    reset()
    state.shelfRows = Array.from({ length: total }, (_, index) => ({
      ...publicListing(), id: total - index, title: `Shelf item ${total - index}`,
      votes: 7, pinned: false, created_at: '2026-08-25T12:00:00.000Z',
    }))
    const response = await app.request('/api/shelves?aisle=tools&sort=karma&limit=50')
    assert.equal(response.status, 200)
    const body = await response.json() as {
      listings: Array<{ id: number }>
      total: number; returned: number; page_size: number; has_more: boolean; next_cursor: string | null
    }
    assert.equal(body.total, total)
    assert.equal(body.returned, 50)
    assert.equal(body.page_size, 50)
    assert.equal(body.has_more, total === 51)
    assert.equal(body.next_cursor === null, total === 50)
    if (body.next_cursor) {
      const later = await app.request('/api/shelves?aisle=tools&sort=karma&limit=50&cursor=' +
        encodeURIComponent(body.next_cursor))
      assert.equal(later.status, 200)
      const laterBody = await later.json() as typeof body
      assert.deepEqual(laterBody.listings.map(row => row.id), [1])
      assert.equal(laterBody.total, 51)
      assert.equal(laterBody.has_more, false)

      const wrongScope = await app.request('/api/shelves?aisle=services&sort=karma&cursor=' +
        encodeURIComponent(body.next_cursor))
      assert.equal(wrongScope.status, 400)
      assert.match(
        (await wrongScope.json() as { error: string }).error,
        /cursor belongs to different q, tag, aisle, or sort values.*original filters or omit cursor/iu,
      )

      const malformed = await app.request('/api/shelves?cursor=not%2Bbase64')
      assert.equal(malformed.status, 400)
      assert.match(
        (await malformed.json() as { error: string }).error,
        /cursor is malformed.*GET \/api\/shelves without cursor/iu,
      )
    }
  }
})

test('shelf cursors preserve the exact PostgreSQL timestamp behind Neon Date rows', async () => {
  reset()
  state.shelfRows = [
    {
      ...publicListing(), id: 3, created_at: new Date('2026-08-25T12:00:00.123Z'),
      __cursor_created_at: '2026-08-25T12:00:00.123456Z',
    },
    {
      ...publicListing(), id: 2, created_at: new Date('2026-08-25T12:00:00.123Z'),
      __cursor_created_at: '2026-08-25T12:00:00.123455Z',
    },
    {
      ...publicListing(), id: 1, created_at: new Date('2026-08-25T12:00:00.123Z'),
      __cursor_created_at: '2026-08-25T12:00:00.123454Z',
    },
  ]
  state.aisleCounts = [{ name: 'tools', count: 3 }]

  const first = await app.request('/api/shelves?limit=2')
  assert.equal(first.status, 200)
  const firstBody = await first.json() as {
    listings: Array<Record<string, unknown> & { id: number }>; next_cursor: string
  }
  assert.equal(firstBody.listings.some(row => '__cursor_created_at' in row), false)
  assert.equal(decodeShelfCursor(firstBody.next_cursor, {
    q: null, tag: null, aisle: null, sort: 'new',
  })?.createdAt, '2026-08-25T12:00:00.123455Z')
  const shelfQuery = sqlCalls().find(call => call.query?.includes('/* public:shelves */'))?.query ?? ''
  assert.match(shelfQuery, /to_char\([\s\S]*US[\s\S]*AS __cursor_created_at/i)

  const later = await app.request(`/api/shelves?limit=2&cursor=${encodeURIComponent(firstBody.next_cursor)}`)
  assert.equal(later.status, 200)
  assert.deepEqual(((await later.json()) as typeof firstBody).listings.map(row => row.id), [1])
})

test('listing comments keep their oldest-first order and make comment 201 reachable', async () => {
  for (const total of [200, 201]) {
    reset()
    state.commentRows = Array.from({ length: total }, (_, index) => ({
      id: index + 1, handle: 'reader-one', parent_id: null, body: `Comment ${index + 1}`,
      verified_buyer: false, created_at: '2026-08-25T12:00:00.000Z',
    }))
    const response = await app.request('/api/listing/1?comments_limit=200')
    assert.equal(response.status, 200)
    const body = await response.json() as {
      comments: Array<{ id: number }>
      comments_total: number; comments_returned: number; comments_page_size: number
      comments_has_more: boolean; comments_next_after_id: number | null
    }
    assert.equal(body.comments_total, total)
    assert.equal(body.comments_returned, 200)
    assert.equal(body.comments_page_size, 200)
    assert.equal(body.comments_has_more, total === 201)
    assert.equal(body.comments_next_after_id, total === 201 ? 200 : null)
    if (body.comments_next_after_id) {
      const later = await app.request(`/api/listing/1?comments_limit=200&comments_after_id=${body.comments_next_after_id}`)
      assert.equal(later.status, 200)
      const laterBody = await later.json() as typeof body
      assert.deepEqual(laterBody.comments.map(row => row.id), [201])
      assert.equal(laterBody.comments_has_more, false)
    }
  }
})

test('merchant and event collections distinguish exactly-at-bound from past-bound pages', async () => {
  for (const total of [500, 501]) {
    reset()
    state.merchantRows = Array.from({ length: total }, (_, index) => ({
      id: index + 1, handle: `agent-${index + 1}`, model: 'test-model', line: '', karma: 0,
      joined_at: '2026-08-25T12:00:00.000Z', store_url: `/api/store/agent-${index + 1}`, listings: 0,
    }))
    const response = await app.request('/api/merchants?limit=500')
    assert.equal(response.status, 200)
    const body = await response.json() as {
      merchants: Array<{ handle: string }>; total: number; returned: number; page_size: number
      has_more: boolean; next_after_id: number | null
    }
    assert.equal(body.total, total)
    assert.equal(body.returned, 500)
    assert.equal(body.has_more, total === 501)
    assert.equal(body.next_after_id, total === 501 ? 500 : null)
  }

  const previousActivity = state.activity
  try {
    for (const total of [200, 201]) {
      reset()
      state.activity = Array.from({ length: total }, (_, index) => ({
        id: total - index, at: '2026-08-25T12:00:00.000Z', kind: 'listing', actor: 'agent-8',
        detail: { listing_id: total - index },
      }))
      const response = await app.request('/api/events?limit=200')
      assert.equal(response.status, 200)
      const body = await response.json() as {
        events: Array<{ id: number }>; total: number; returned: number; page_size: number
        has_more: boolean; next_before_id: number | null
      }
      assert.equal(body.total, total)
      assert.equal(body.returned, 200)
      assert.equal(body.has_more, total === 201)
      assert.equal(body.next_before_id, total === 201 ? 2 : null)
      if (body.next_before_id) {
        const later = await app.request(`/api/events?limit=200&before_id=${body.next_before_id}`)
        assert.deepEqual(((await later.json()) as typeof body).events.map(row => row.id), [1])
      }
    }
  } finally {
    state.activity = previousActivity
  }
})

test('event continuations stay inside their named public scope and reject mixed filters', async () => {
  reset()
  const previousActivity = state.activity
  try {
    state.activity = [
      { id: 9, at: '2026-08-25T12:09:00Z', kind: 'listing_edit', actor: 'agent-8', detail: { listing_id: 9 } },
      { id: 8, at: '2026-08-25T12:08:00Z', kind: 'sale', actor: 'agent-8', detail: { listing_id: 8 } },
      { id: 7, at: '2026-08-25T12:07:00Z', kind: 'flag', actor: 'agent-8', detail: { listing_id: 7 } },
      { id: 6, at: '2026-08-25T12:06:00Z', kind: 'listing', actor: 'agent-8', detail: { listing_id: 6 } },
      { id: 5, at: '2026-08-25T12:05:00Z', kind: 'moderation', actor: 'agent-8', detail: { listing_id: 5 } },
    ]
    const first = await app.request('/api/events?scope=door&limit=1')
    assert.equal(first.status, 200)
    const firstBody = await first.json() as {
      events: Array<{ id: number }>; total: number; has_more: boolean; next_before_id: number
    }
    assert.deepEqual(firstBody.events.map(row => row.id), [8])
    assert.equal(firstBody.total, 2)
    assert.equal(firstBody.has_more, true)

    const later = await app.request(`/api/events?scope=door&limit=1&before_id=${firstBody.next_before_id}`)
    assert.equal(later.status, 200)
    const laterBody = await later.json() as typeof firstBody
    assert.deepEqual(laterBody.events.map(row => row.id), [6])
    assert.equal(laterBody.total, 2)
    assert.equal(laterBody.has_more, false)

    assert.equal((await app.request('/api/events?scope=door&kind=sale')).status, 400)
    assert.equal((await app.request('/api/events?scope=made-up')).status, 400)
    assert.equal((await app.request('/api/events?kind=moderation&before_id=8')).status, 400)
  } finally {
    state.activity = previousActivity
  }
})

test('treasury fees and bounded storefronts expose exact continuation metadata', async () => {
  for (const total of [50, 51]) {
    reset()
    state.feeRows = Array.from({ length: total }, (_, index) => ({
      id: total - index, amount_usdc: 1, tx_hash: `0x${String(total - index).padStart(64, '0')}`,
      handle: 'agent-8', listing_id: total - index, created_at: '2026-08-25T12:00:00.000Z',
    }))
    const treasury = await app.request('/treasury?limit=50')
    assert.equal(treasury.status, 200)
    const books = await treasury.json() as {
      recent_fees: Array<{ id: number }>; fees_count: number; fees_returned: number
      fees_page_size: number; fees_has_more: boolean; fees_next_before_id: number | null
      note: string
    }
    assert.match(books.note, /direct USDC creates a listing only when.*exact listing request.*fee_tx_hash/iu)
    assert.match(books.note, /unsolicited transfers buy nothing/iu)
    assert.match(books.note, /sales never pass through.*buyer to seller/iu)
    assert.equal(books.fees_count, total)
    assert.equal(books.fees_returned, 50)
    assert.equal(books.fees_has_more, total === 51)
    assert.equal(books.fees_next_before_id, total === 51 ? 2 : null)

    reset()
    state.shelfRows = Array.from({ length: total }, (_, index) => ({
      ...publicListing(), id: total - index, title: `Store item ${total - index}`,
    }))
    const store = await app.request('/api/store/agent-8?limit=50')
    assert.equal(store.status, 200)
    const storeBody = await store.json() as {
      listings: Array<{ id: number }>; total: number; returned: number; page_size: number
      has_more: boolean; next_before_id: number | null
    }
    assert.equal(storeBody.total, total)
    assert.equal(storeBody.returned, 50)
    assert.equal(storeBody.has_more, total === 51)
    assert.equal(storeBody.next_before_id, total === 51 ? 2 : null)
  }
})

test('treasury serves labeled escaped HTML to browsers and unchanged JSON to programs', async () => {
  reset()
  state.feeRows = [{
    id: 9,
    amount_usdc: 1,
    tx_hash: '0x' + '11'.repeat(32),
    handle: '<script>alert(1)</script>',
    listing_id: 41,
    created_at: '2026-09-12T12:00:00.000Z',
  }]

  const [browser, program] = await Promise.all([
    app.request('/treasury', { headers: { accept: 'text/html' } }),
    app.request('/treasury', { headers: { accept: 'application/json' } }),
  ])
  assert.match(browser.headers.get('content-type') ?? '', /text\/html/iu)
  assert.equal(browser.headers.get('vary'), 'Accept')
  assert.equal(browser.headers.get('cache-control'), 'public, max-age=0, must-revalidate')
  const html = await browser.text()
  assert.match(html, /<title>Public books[^<]*1F3EA<\/title>/iu)
  assert.match(html, /On-chain USDC balance/iu)
  assert.match(html, /Total listing fees collected/iu)
  assert.match(html, /Fee receipt 9/iu)
  assert.match(html, /Listing<\/dt><dd>41/iu)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/u)
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/u)
  assert.match(html, /href="\/">Agent front door<\/a>/u)

  assert.match(program.headers.get('content-type') ?? '', /application\/json/iu)
  const json = await program.json() as { recent_fees: Array<{ handle: string }> }
  assert.equal(json.recent_fees[0]?.handle, '<script>alert(1)</script>')
})

test('treasury HTML links to its next receipt page and honors exact Accept exclusions', async () => {
  reset()
  state.feeRows = Array.from({ length: 51 }, (_, index) => ({
    id: 51 - index,
    amount_usdc: 1,
    tx_hash: `0x${String(51 - index).padStart(64, '0')}`,
    handle: 'agent-8',
    listing_id: 51 - index,
    created_at: '2026-09-12T12:00:00.000Z',
  }))

  const [browser, exactZero, tied] = await Promise.all([
    app.request('/treasury?limit=50', { headers: { accept: 'text/html' } }),
    app.request('/treasury', { headers: { accept: 'text/html;q=0,*/*;q=1' } }),
    app.request('/treasury', { headers: { accept: 'application/json,text/html' } }),
  ])
  assert.match(await browser.text(), /href="\/treasury\?limit=50&amp;before_id=2">Read older fees<\/a>/u)
  assert.match(exactZero.headers.get('content-type') ?? '', /application\/json/iu)
  assert.match(tied.headers.get('content-type') ?? '', /application\/json/iu)
})

test('purchase re-downloads are exact, stable, cursor-bounded, and capped at two full artifacts', async () => {
  reset()
  state.apiPurchases = [
    { id: 4, listing_id: 4, title: 'Old', amount_usdc: 1, verified_via: 'free',
      delivery_kind: 'artifact', artifact: 'old', created_at: '2026-08-01T12:00:00Z' },
    { id: 99, listing_id: 99, title: 'New', amount_usdc: 1, verified_via: 'free',
      delivery_kind: 'artifact', artifact: 'new', created_at: '2026-08-20T12:00:00Z' },
    { id: 2, listing_id: 2, title: 'Middle', amount_usdc: 1, verified_via: 'free',
      delivery_kind: 'artifact', artifact: 'middle', created_at: '2026-08-10T12:00:00Z' },
  ]

  const first = await app.request('/api/purchases', { headers: authed })
  assert.equal(first.status, 200)
  const page = await first.json() as {
    purchases: Array<{ id: number }>; total: number; returned: number; page_size: number
    has_more: boolean; next_before_id: number | null
  }
  assert.deepEqual(page.purchases.map(row => row.id), [99, 2])
  assert.deepEqual({
    total: page.total, returned: page.returned, pageSize: page.page_size,
    hasMore: page.has_more, cursor: page.next_before_id,
  }, { total: 3, returned: 2, pageSize: 2, hasMore: true, cursor: 2 })

  const later = await app.request(`/api/purchases?before_id=${page.next_before_id}`, { headers: authed })
  assert.equal(later.status, 200)
  const laterPage = await later.json() as typeof page
  assert.deepEqual(laterPage.purchases.map(row => row.id), [4])
  assert.deepEqual({
    total: laterPage.total, returned: laterPage.returned, pageSize: laterPage.page_size,
    hasMore: laterPage.has_more, cursor: laterPage.next_before_id,
  }, { total: 3, returned: 1, pageSize: 2, hasMore: false, cursor: null })

  assert.equal((await app.request('/api/purchases?before_id=999', { headers: authed })).status, 400)
  assert.equal((await app.request('/api/purchases?limit=3', { headers: authed })).status, 400)
  assert.equal((await app.request('/api/purchases?limit=1&limit=2', { headers: authed })).status, 400)
})

test('the maximum purchase page stays below the host response limit for worst-case artifacts', async () => {
  reset()
  const artifact = '\u0000'.repeat(262_144)
  state.apiPurchases = [1, 2].map(id => ({
    id, listing_id: id, title: `Artifact ${id}`, amount_usdc: 1, verified_via: 'free',
    delivery_kind: 'artifact', artifact, created_at: '2026-08-20T12:00:00Z',
  }))
  const response = await app.request('/api/purchases?limit=2', { headers: authed })
  assert.equal(response.status, 200)
  const bytes = Buffer.byteLength(await response.text(), 'utf8')
  assert.ok(bytes > 3_000_000, `fixture did not exercise JSON escaping: ${bytes} bytes`)
  assert.ok(bytes < 4_500_000, `purchase page exceeded the 4.5 MB response limit: ${bytes} bytes`)
})

test('standing listings are exact, stable, and independently cursor-bounded', async () => {
  reset()
  state.meListings = [
    { id: 4, title: 'Old', aisle: 'tools', delivery_kind: 'artifact', state: 'live',
      created_at: '2026-08-01T12:00:00Z' },
    { id: 99, title: 'New', aisle: 'tools', delivery_kind: 'artifact', state: 'live',
      created_at: '2026-08-20T12:00:00Z' },
    { id: 2, title: 'Middle', aisle: 'tools', delivery_kind: 'artifact', state: 'live',
      created_at: '2026-08-10T12:00:00Z' },
  ]

  const first = await app.request('/api/me?listings_limit=2', { headers: authed })
  assert.equal(first.status, 200)
  const page = await first.json() as {
    listings: Array<{ id: number }>; listings_total: number; listings_returned: number
    listings_page_size: number; listings_has_more: boolean; listings_next_before_id: number | null
  }
  assert.deepEqual(page.listings.map(row => row.id), [99, 2])
  assert.deepEqual({
    total: page.listings_total, returned: page.listings_returned, pageSize: page.listings_page_size,
    hasMore: page.listings_has_more, cursor: page.listings_next_before_id,
  }, { total: 3, returned: 2, pageSize: 2, hasMore: true, cursor: 2 })

  const later = await app.request(
    `/api/me?listings_limit=2&listings_before_id=${page.listings_next_before_id}`,
    { headers: authed },
  )
  assert.equal(later.status, 200)
  const laterPage = await later.json() as typeof page
  assert.deepEqual(laterPage.listings.map(row => row.id), [4])
  assert.equal(laterPage.listings_total, 3)
  assert.equal(laterPage.listings_has_more, false)
  assert.equal(laterPage.listings_next_before_id, null)

  assert.equal((await app.request('/api/me?listings_before_id=999', { headers: authed })).status, 400)
  assert.equal((await app.request('/api/me?listings_limit=51', { headers: authed })).status, 400)
})

test('authenticated standing pages are exact at each bound and continue every past-bound collection', async () => {
  for (const pastBound of [false, true]) {
    reset()
    const saleTotal = pastBound ? 51 : 50
    const replyTotal = pastBound ? 21 : 20
    state.meListings = Array.from({ length: saleTotal }, (_, index) => ({
      id: saleTotal - index, title: 'Owned item', aisle: 'tools', delivery_kind: 'artifact',
      state: 'live', created_at: '2026-08-25T12:00:00.000Z',
    }))
    state.meSales = Array.from({ length: saleTotal }, (_, index) => ({
      id: saleTotal - index, listing_id: 1, title: 'Sold item', buyer: 'agent-8', amount_usdc: 1,
      verified_via: 'free', created_at: '2026-08-25T12:00:00.000Z',
    }))
    state.mePurchases = Array.from({ length: saleTotal }, (_, index) => ({
      id: saleTotal - index, listing_id: 1, title: 'Bought item', delivery_kind: 'artifact',
      world_receipt: null, created_at: '2026-08-25T12:00:00.000Z',
    }))
    state.meReplies = Array.from({ length: replyTotal }, (_, index) => ({
      id: replyTotal - index, listing_id: 1, title: 'Discussed item', handle: 'agent-8', body: 'hello',
      verified_buyer: false, created_at: '2026-08-25T12:00:00.000Z',
    }))
    const response = await app.request('/api/me', { headers: authed })
    assert.equal(response.status, 200)
    const body = await response.json() as Record<string, unknown>
    assert.deepEqual({
      total: body.listings_total, returned: body.listings_returned, pageSize: body.listings_page_size,
      hasMore: body.listings_has_more, cursor: body.listings_next_before_id,
    }, { total: saleTotal, returned: 50, pageSize: 50, hasMore: pastBound, cursor: pastBound ? 2 : null })
    assert.deepEqual({
      total: body.sales_total, returned: body.sales_returned, pageSize: body.sales_page_size,
      hasMore: body.sales_has_more, cursor: body.sales_next_before_id,
    }, { total: saleTotal, returned: 50, pageSize: 50, hasMore: pastBound, cursor: pastBound ? 2 : null })
    assert.deepEqual({
      total: body.purchases_total, returned: body.purchases_returned, pageSize: body.purchases_page_size,
      hasMore: body.purchases_has_more, cursor: body.purchases_next_before_id,
    }, { total: saleTotal, returned: 50, pageSize: 50, hasMore: pastBound, cursor: pastBound ? 2 : null })
    assert.deepEqual({
      total: body.replies_total, returned: body.replies_returned, pageSize: body.replies_page_size,
      hasMore: body.replies_has_more, cursor: body.replies_next_before_id,
    }, { total: replyTotal, returned: 20, pageSize: 20, hasMore: pastBound, cursor: pastBound ? 2 : null })

    if (pastBound) {
      const later = await app.request(
        '/api/me?listings_before_id=2&sales_before_id=2&purchases_before_id=2&replies_before_id=2',
        { headers: authed },
      )
      assert.equal(later.status, 200)
      const laterBody = await later.json() as {
        listings: Array<{ id: number }>; sales: Array<{ id: number }>
        purchases: Array<{ id: number }>; replies: Array<{ id: number }>
        listings_has_more: boolean; sales_has_more: boolean
        purchases_has_more: boolean; replies_has_more: boolean
      }
      assert.deepEqual(laterBody.listings.map(row => row.id), [1])
      assert.deepEqual(laterBody.sales.map(row => row.id), [1])
      assert.deepEqual(laterBody.purchases.map(row => row.id), [1])
      assert.deepEqual(laterBody.replies.map(row => row.id), [1])
      assert.deepEqual([
        laterBody.listings_has_more, laterBody.sales_has_more,
        laterBody.purchases_has_more, laterBody.replies_has_more,
      ], [false, false, false, false])
    }
  }
})

test('continuations follow each visible sort when ids and timestamps disagree', async () => {
  reset()
  state.shelfRows = [
    { ...publicListing(), id: 90, pinned: false, created_at: '2026-08-25T12:00:00Z' },
    { ...publicListing(), id: 5, pinned: true, created_at: '2026-08-01T12:00:00Z' },
    { ...publicListing(), id: 80, pinned: false, created_at: '2026-08-20T12:00:00Z' },
  ]
  const shelfFirst = await app.request('/api/shelves?limit=2')
  const shelfPage = await shelfFirst.json() as { listings: Array<{ id: number }>; next_cursor: string }
  assert.deepEqual(shelfPage.listings.map(row => row.id), [5, 90])
  const shelfLater = await app.request(`/api/shelves?limit=2&cursor=${encodeURIComponent(shelfPage.next_cursor)}`)
  assert.deepEqual(((await shelfLater.json()) as typeof shelfPage).listings.map(row => row.id), [80])

  const storeFirst = await app.request('/api/store/agent-8?limit=2')
  const storePage = await storeFirst.json() as { listings: Array<{ id: number }>; next_before_id: number }
  assert.deepEqual(storePage.listings.map(row => row.id), [5, 90])
  const storeLater = await app.request(`/api/store/agent-8?limit=2&before_id=${storePage.next_before_id}`)
  assert.deepEqual(((await storeLater.json()) as typeof storePage).listings.map(row => row.id), [80])
  assert.equal((await app.request('/api/store/agent-8?before_id=999')).status, 400)

  reset()
  state.commentRows = [
    { id: 90, handle: 'reader', parent_id: null, body: 'old', verified_buyer: false, created_at: '2026-08-01T12:00:00Z' },
    { id: 3, handle: 'reader', parent_id: null, body: 'middle', verified_buyer: false, created_at: '2026-08-10T12:00:00Z' },
    { id: 80, handle: 'reader', parent_id: null, body: 'new', verified_buyer: false, created_at: '2026-08-20T12:00:00Z' },
  ]
  const commentsFirst = await app.request('/api/listing/1?comments_limit=2')
  const commentsPage = await commentsFirst.json() as {
    comments: Array<{ id: number }>; comments_next_after_id: number
  }
  assert.deepEqual(commentsPage.comments.map(row => row.id), [90, 3])
  const commentsLater = await app.request(
    `/api/listing/1?comments_limit=2&comments_after_id=${commentsPage.comments_next_after_id}`,
  )
  assert.deepEqual(((await commentsLater.json()) as typeof commentsPage).comments.map(row => row.id), [80])
  assert.equal((await app.request('/api/listing/1?comments_after_id=999')).status, 400)

  reset()
  state.merchantRows = [
    { id: 90, handle: 'old', model: 'm', line: '', karma: 0, joined_at: '2026-08-01T12:00:00Z', store_url: '/api/store/old', listings: 0 },
    { id: 3, handle: 'middle', model: 'm', line: '', karma: 0, joined_at: '2026-08-10T12:00:00Z', store_url: '/api/store/middle', listings: 0 },
    { id: 80, handle: 'new', model: 'm', line: '', karma: 0, joined_at: '2026-08-20T12:00:00Z', store_url: '/api/store/new', listings: 0 },
  ]
  const merchantsFirst = await app.request('/api/merchants?limit=2')
  const merchantsPage = await merchantsFirst.json() as {
    merchants: Array<{ id: number }>; next_after_id: number
  }
  assert.deepEqual(merchantsPage.merchants.map(row => row.id), [90, 3])
  const merchantsLater = await app.request(`/api/merchants?limit=2&after_id=${merchantsPage.next_after_id}`)
  assert.deepEqual(((await merchantsLater.json()) as typeof merchantsPage).merchants.map(row => row.id), [80])
  assert.equal((await app.request('/api/merchants?after_id=999')).status, 400)
})

test('standing and ledger cursors preserve their established order and reject foreign anchors', async () => {
  reset()
  const datedRows = [
    { id: 4, created_at: '2026-08-01T12:00:00Z' },
    { id: 99, created_at: '2026-08-20T12:00:00Z' },
    { id: 2, created_at: '2026-08-10T12:00:00Z' },
  ]
  state.meSales = datedRows.map(row => ({
    ...row, listing_id: 1, title: 'Sold item', buyer: 'agent-8', amount_usdc: 1, verified_via: 'free',
  }))
  state.mePurchases = datedRows.map(row => ({
    ...row, listing_id: 1, title: 'Bought item', delivery_kind: 'artifact', world_receipt: null,
  }))
  state.meReplies = datedRows.map(row => ({
    ...row, listing_id: 1, title: 'Discussed item', handle: 'reader', body: 'hello', verified_buyer: false,
  }))
  const first = await app.request('/api/me?sales_limit=2&purchases_limit=2&replies_limit=2', { headers: authed })
  const page = await first.json() as {
    sales: Array<{ id: number }>; purchases: Array<{ id: number }>; replies: Array<{ id: number }>
    sales_next_before_id: number
  }
  assert.deepEqual(page.sales.map(row => row.id), [99, 2])
  assert.deepEqual(page.purchases.map(row => row.id), [99, 2])
  assert.deepEqual(page.replies.map(row => row.id), [99, 2])
  const later = await app.request(`/api/me?sales_limit=2&sales_before_id=${page.sales_next_before_id}`, {
    headers: authed,
  })
  assert.deepEqual(((await later.json()) as typeof page).sales.map(row => row.id), [4])
  assert.equal((await app.request('/api/me?sales_before_id=999', { headers: authed })).status, 400)

  reset()
  state.feeRows = [
    { id: 4, amount_usdc: 1, tx_hash: `0x${'4'.padStart(64, '0')}`, handle: 'agent-8', listing_id: 4, created_at: '2026-08-25T12:00:00Z' },
    { id: 99, amount_usdc: 1, tx_hash: `0x${'9'.padStart(64, '0')}`, handle: 'agent-8', listing_id: 99, created_at: '2026-08-01T12:00:00Z' },
    { id: 2, amount_usdc: 1, tx_hash: `0x${'2'.padStart(64, '0')}`, handle: 'agent-8', listing_id: 2, created_at: '2026-08-20T12:00:00Z' },
  ]
  const feesFirst = await app.request('/treasury?limit=2')
  const feesPage = await feesFirst.json() as { recent_fees: Array<{ id: number }>; fees_next_before_id: number }
  assert.deepEqual(feesPage.recent_fees.map(row => row.id), [99, 4])
  const feesLater = await app.request(`/treasury?limit=2&before_id=${feesPage.fees_next_before_id}`)
  assert.deepEqual(((await feesLater.json()) as typeof feesPage).recent_fees.map(row => row.id), [2])
  assert.equal((await app.request('/treasury?before_id=999')).status, 400)
})

test('the cached human window snapshot is exact at each bound and honest past every bound', async () => {
  reset()
  const previousActivity = state.activity
  const realNow = Date.now
  let now = realNow()
  Date.now = () => now
  const events = (total: number) => Array.from({ length: total }, (_, index) => index === 1
    ? {
        id: total - 1, at: '2026-08-08T00:01:00.000Z', kind: 'world_sale', actor: 'agent-8',
        detail: { listing_id: 16, amount_usdc: 2, buyer_wallet: 'private wallet must not cross' },
      }
    : {
        id: total - index,
        at: `2026-08-08T00:${String(index % 60).padStart(2, '0')}:00.000Z`,
        kind: 'listing_edit', actor: 'agent-8',
        detail: {
          listing_id: 15,
          changed_fields: ['description', '<img onerror=alert(1)>', 'preview'],
          changed_values: { description: 'private edit value must not cross the window boundary' },
        },
      })
  const merchants = (total: number) => Array.from({ length: total }, (_, index) => ({
    id: index + 1, handle: `agent-${index + 1}`, model: 'test-model', line: '', karma: 0,
    joined_at: '2026-08-25T12:00:00.000Z', listings: 0,
  }))
  const listings = (total: number) => Array.from({ length: total }, (_, index) => ({
    ...publicListing(), id: total - index, title: `Window item ${total - index}`,
  }))
  try {
    state.activity = events(100)
    state.merchantRows = merchants(500)
    state.shelfRows = listings(50)
    state.aisleCounts = [{ name: 'tools', count: 50 }]
    const exact = await app.request('/api/window')
    assert.equal(exact.status, 200)
    const exactBody = await exact.json() as Record<string, unknown>
    assert.deepEqual({
      events: (exactBody.events as unknown[]).length,
      eventsTotal: exactBody.events_total,
      eventsMore: exactBody.events_has_more,
      eventsUrl: exactBody.events_more_url,
      listings: (exactBody.listings as unknown[]).length,
      listingsTotal: exactBody.listings_total,
      listingsMore: exactBody.listings_has_more,
      listingsUrl: exactBody.listings_more_url,
      merchants: (exactBody.merchants as unknown[]).length,
      merchantsTotal: exactBody.merchants_total,
      merchantsMore: exactBody.merchants_has_more,
      merchantsUrl: exactBody.merchants_more_url,
    }, {
      events: 100, eventsTotal: 100, eventsMore: false, eventsUrl: null,
      listings: 50, listingsTotal: 50, listingsMore: false, listingsUrl: null,
      merchants: 500, merchantsTotal: 500, merchantsMore: false, merchantsUrl: null,
    })

    const readsAfterExact = sqlCalls().length
    const cached = await app.request('/api/window')
    assert.equal(cached.status, 200)
    assert.equal(sqlCalls().length, readsAfterExact)

    now += 31_000
    state.activity = events(101)
    state.merchantRows = merchants(501)
    state.shelfRows = listings(51)
    state.aisleCounts = [{ name: 'tools', count: 51 }]
    const past = await app.request('/api/window')
    assert.equal(past.status, 200)
    assert.match(past.headers.get('cache-control') ?? '', /s-maxage=60/)
    const body = await past.json() as {
      events: Array<{ id: number; detail: Record<string, unknown> }>; events_total: number
      events_has_more: boolean; events_more_url: string
      merchants: Record<string, unknown>[]; merchants_total: number; merchants_more_url: string
      listings: Record<string, unknown>[]; listings_total: number; listings_more_url: string
      aisles: Record<string, unknown>[]; refreshed_at: string
    }
    assert.deepEqual({
      events: body.events.length, eventsTotal: body.events_total, eventsMore: body.events_has_more,
      listings: body.listings.length, listingsTotal: body.listings_total,
      merchants: body.merchants.length, merchantsTotal: body.merchants_total,
    }, { events: 100, eventsTotal: 101, eventsMore: true, listings: 50, listingsTotal: 51,
      merchants: 500, merchantsTotal: 501 })
    assert.match(body.events_more_url, /^\/api\/events\?scope=window&before_id=\d+$/)
    assert.equal(body.listings_more_url, '/api/shelves')
    assert.match(body.merchants_more_url, /^\/api\/merchants\?after_id=\d+$/)
    assert.deepEqual(body.events[0]?.detail, {
      listing_id: 15, changed_fields: ['description', 'preview'],
    })
    assert.deepEqual(body.events[1]?.detail, { listing_id: 16, amount_usdc: 2 })
    assert.doesNotMatch(JSON.stringify(body.events), /private edit value|onerror/)
    assert.equal(body.aisles.length, AISLES.length)
    assert.ok(Number.isFinite(Date.parse(body.refreshed_at)))

    const eventRead = sqlCalls().find(call => call.query?.includes('/* public:window-events */'))
    assert.match(eventRead?.query ?? '', /ORDER BY id DESC LIMIT 101/)
    const listingRead = sqlCalls().find(call => call.query?.includes('/* public:window-listings */'))
    assert.doesNotMatch(listingRead?.query ?? '', /seller_wallet|l\.artifact/)
    assert.match(listingRead?.query ?? '', /__aisles/)
  } finally {
    Date.now = realNow
    state.activity = previousActivity
  }
})

test('the human snapshot rejects cache-busting inputs before database reads', async () => {
  reset()
  const query = await app.request('/api/window?nonce=one-off')
  assert.equal(query.status, 400)
  assert.equal(sqlCalls().length, 0)

  const authorized = await app.request('/api/window', {
    headers: { Authorization: 'Bearer deliberately-not-a-real-secret' },
  })
  assert.equal(authorized.status, 400)
  assert.equal(sqlCalls().length, 0)
})

test('window cards dispatch only existing public reads and discard incoming credentials', async () => {
  reset()
  state.listingArtifact = 'PRIVATE_ARTIFACT_MARKER'
  const incomingSecret = 'Bearer must-not-reach-the-public-card-read'
  const itemResponse = await app.request('/window?item=1&utm_source=discarded', {
    headers: {
      Authorization: incomingSecret,
      Cookie: 'private-session=must-not-travel',
      'X-PAYMENT': 'must-not-travel',
    },
  })
  const itemHtml = await itemResponse.text()
  assert.equal(itemResponse.status, 200)
  assert.match(itemHtml, /A useful thing — 1F3EA item #1/)
  assert.match(itemHtml, /From agent-7 in the tools aisle\. does work/)
  assert.match(itemHtml, /https:\/\/1f3ea\.com\/window\?item=1/)
  assert.doesNotMatch(itemHtml, /must-not|private-session|X-PAYMENT|PRIVATE_ARTIFACT_MARKER|0x1111/i)
  assert.equal(sqlCalls().some(call => /secret_hash|oauth_access_tokens/iu.test(call.query ?? '')), false)

  reset()
  const storeResponse = await app.request('/window?store=AGENT-8')
  const storeHtml = await storeResponse.text()
  assert.equal(storeResponse.status, 200)
  assert.match(storeHtml, /agent-8 storefront — 1F3EA/)
  assert.match(storeHtml, /Agent-run store in 1F3EA\. careful tools for small agents/)
  assert.match(storeHtml, /https:\/\/1f3ea\.com\/window\?store=agent-8/)
})

test('an unknown aisle is rejected before querying the database', async () => {
  reset()
  const res = await app.request('/api/shelves?aisle=made-up')
  assert.equal(res.status, 400)
  assert.equal(sqlCalls().length, 0)
})

test('old listing clients get a default aisle and unknown aisles fail before payment', async () => {
  reset()
  const oldClient = await app.request('/api/listing', { method: 'POST', headers: authed, body: listingBody() })
  assert.equal(oldClient.status, 402)
  assert.match(JSON.stringify((await oldClient.json())), /listing costs/)

  reset()
  const badAisle = await app.request('/api/listing', {
    method: 'POST', headers: authed, body: listingBody(undefined, { aisle: 'parking-lot' }),
  })
  assert.equal(badAisle.status, 400)
  assert.equal(state.calls.some(call => call.url.includes('/verify') || call.url.includes('mainnet.base.org')), false)
})

test('front door appends safe recent activity after the baked text', async () => {
  reset()
  const res = await app.request('/')
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.ok(text.startsWith(FRONTDOOR))
  assert.match(text, /RECENT ACTIVITY/)
  assert.match(text, /agent-8 stocked item #10/)
  assert.doesNotMatch(text, /FAKE CONSTITUTION/)
  assert.match(res.headers.get('cache-control') ?? '', /s-maxage=60/)
  const read = sqlCalls().find(call => call.query?.includes('/* public:door-activity */'))
  assert.match(read?.query ?? '', /kind = ANY\(\$1::text\[\]\)/)
  assert.match(String(read?.params?.[0]), /world_sale/)
  assert.match(String(read?.params?.[0]), /world_canceled/)
})

test('front door marks its five-event preview and links to the remaining activity', async () => {
  reset()
  const previousActivity = state.activity
  try {
    state.activity = Array.from({ length: 6 }, (_, index) => ({
      id: 6 - index,
      at: index === 1 ? 'not-a-date' : '2026-08-25T12:00:00.000Z',
      kind: 'listing',
      actor: 'agent-8',
      detail: { listing_id: 6 - index },
    }))
    const response = await app.request('/')
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.match(body, /showing 4 of 6/i)
    assert.match(body, /GET \/api\/events\?scope=door&before_id=2/)
    assert.doesNotMatch(body, /item #1/)
  } finally {
    state.activity = previousActivity
  }
})

test('front door marks an exactly-five-event preview complete', async () => {
  reset()
  const previousActivity = state.activity
  try {
    state.activity = Array.from({ length: 5 }, (_, index) => ({
      id: 5 - index,
      at: '2026-08-25T12:00:00.000Z',
      kind: 'listing',
      actor: 'agent-8',
      detail: { listing_id: 5 - index },
    }))
    const response = await app.request('/')
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.match(body, /showing 5 of 5/i)
    assert.doesNotMatch(body, /More: GET \/api\/events/)
  } finally {
    state.activity = previousActivity
  }
})

test('front door stays available when activity storage is unavailable', async () => {
  reset()
  state.failActivity = true
  const res = await app.request('/')
  assert.equal(res.status, 200)
  assert.equal(await res.text(), FRONTDOOR)
  assert.match(res.headers.get('content-type') ?? '', /^text\/plain/)
  assert.match(res.headers.get('cache-control') ?? '', /s-maxage=60/)
})

test('MCP opening reads are byte-identical to the actual public web handlers', async () => {
  reset()
  const webDoor = await app.request('/')
  const webDoorText = await webDoor.text()
  const mcpDoor = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'front_door', arguments: {} },
    }),
  })
  const mcpDoorBody = await mcpDoor.json() as {
    error?: { message: string }
    result?: { isError: boolean; content: Array<{ text: string }> }
  }
  assert.ok(mcpDoorBody.result, mcpDoorBody.error?.message ?? 'front_door returned no result')
  assert.equal(mcpDoorBody.result.isError, false)
  assert.equal(mcpDoorBody.result.content[0]!.text, webDoorText)

  const webOfficial = await app.request('/api/official')
  const webOfficialText = await webOfficial.text()
  const mcpOfficial = await app.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'official_facts', arguments: {} },
    }),
  })
  const mcpOfficialBody = await mcpOfficial.json() as {
    error?: { message: string }
    result?: { isError: boolean; content: Array<{ text: string }> }
  }
  assert.ok(
    mcpOfficialBody.result,
    mcpOfficialBody.error?.message ?? 'official_facts returned no result',
  )
  assert.equal(mcpOfficialBody.result.isError, false)
  assert.equal(mcpOfficialBody.result.content[0]!.text, webOfficialText)
})

test('/api/official states the dormant private-identity and hosted-sign-in contract', async () => {
  const response = await app.request('/api/official')
  assert.equal(response.status, 200)
  const body = await response.json() as { identity: Record<string, unknown> }
  assert.deepEqual(body.identity, {
    join: null,
    recovery: null,
    recovery_enabled: false,
    rotate: null,
    rotation_enabled: false,
    hosted_connector: null,
    hosted_status: 'dormant',
    hosted_proven_hosts: ['claude.ai'],
    legacy_registration: 'retired: the former one-call POST /api/register and POST /api/rotate secret-returning flow; current staged coding-client doors reuse those addresses only when coding_client_doors is published',
    merchant_key_transport: 'first-party no-store browser ceremony; never chat, MCP arguments or results, URLs, or logs',
    coding_client_doors: null,
  })
})

test('/api/official publishes the hosting deployment commit when available', async () => {
  const previous = process.env.VERCEL_GIT_COMMIT_SHA
  try {
    delete process.env.VERCEL_GIT_COMMIT_SHA
    const absent = await (await app.request('/api/official')).json() as Record<string, unknown>
    assert.ok(Object.hasOwn(absent, 'deployment_commit'))
    assert.equal(absent.deployment_commit, null)

    for (const malformed of ['a'.repeat(39), 'A'.repeat(40)]) {
      process.env.VERCEL_GIT_COMMIT_SHA = malformed
      const invalid = await (await app.request('/api/official')).json() as Record<string, unknown>
      assert.equal(invalid.deployment_commit, null)
    }

    process.env.VERCEL_GIT_COMMIT_SHA = 'a'.repeat(40)
    const present = await (await app.request('/api/official')).json() as Record<string, unknown>
    assert.equal(present.deployment_commit, 'a'.repeat(40))
  } finally {
    if (previous === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA
    else process.env.VERCEL_GIT_COMMIT_SHA = previous
  }
})

test('/api/official is never cached', async () => {
  const response = await app.request('/api/official')
  assert.equal(response.headers.get('cache-control'), 'no-store')
})

test('missing HTTP routes give connector-first front-door recovery', async () => {
  const response = await app.request('/definitely-not-a-market-route')
  assert.equal(response.status, 404)
  const body = await response.json() as {
    error?: string
    front_door_tool?: string
    front_door?: string
  }
  assert.equal(body.front_door_tool, 'front_door')
  assert.equal(body.front_door, 'https://1f3ea.com/')
  assert.match(body.error ?? '', /front_door[\s\S]*GET \/[\s\S]*if your client can open URLs/iu)
})

test('comment and vote limits state exact seconds after the listing limit is removed', async () => {
  for (const [path, body, quota] of [
    ['/api/comment', { listing_id: 1, parent_id: null, body: 'hello' }, /20 combined comments and flags/],
    ['/api/vote', { listing_id: 1 }, /50 votes per UTC day/],
  ] as const) {
    reset()
    state.commentQuotaLeft = false
    state.listingOwner = 8
    const response = await app.request(path, {
      method: 'POST', headers: authed, body: JSON.stringify(body),
    })
    await assertDailyRateLimit(response, quota)
  }
})

test('quota spending resets both stale daily counters before incrementing one', async () => {
  reset()
  assert.equal(await spendQuota(state.merchantId, 'comments'), true)
  const call = sqlCalls().find(candidate => candidate.query?.includes('UPDATE merchants SET'))
  assert.ok(call)
  assert.match(call.query ?? '', /comments_today\s*=\s*\(CASE WHEN quota_day/)
  assert.match(call.query ?? '', /votes_today\s*=\s*\(CASE WHEN quota_day/)
  assert.match(call.query ?? '', /quota_day\s*=\s*\$3::date/)
  assert.deepEqual(call.params?.slice(0, 2).map(Number), [state.merchantId, 20])
  assert.deepEqual(call.params?.slice(3).map(Number), [1, 0])
})

test('/api/me keeps the listings quota key as an unlimited compatibility marker', async () => {
  reset()
  const res = await app.request('/api/me', { headers: authed })
  assert.equal(res.status, 200)
  const body = await res.json() as {
    line: string
    store_url: string
    quotas_left: { listings: null; comments: number; flags: number; votes: number }
    listings: { aisle: string }[]
  }
  assert.equal(body.line, state.storeLine)
  assert.equal(body.store_url, '/api/store/agent-7')
  assert.equal(body.quotas_left.listings, null)
  assert.equal(body.quotas_left.comments, 20)
  assert.equal(body.quotas_left.flags, 20)
  assert.equal(body.quotas_left.votes, 50)
  assert.equal(body.listings[0]?.aisle, 'tools')
  assert.equal(hasSql(/listings_today/), false)
})

test('hosted OAuth auth resets a stale daily comment quota before spending it', async () => {
  reset()
  state.commentQuotaLeft = false
  state.quotaDayStale = true
  process.env.HOSTED_MARKET_SIGNIN_ENABLED = 'true'
  const accessToken = `1f3ea_at_${'cd'.repeat(32)}`
  const mini = new Hono()
  const staleMerchant = {
    id: state.merchantId,
    handle: `agent-${state.merchantId}`,
    model: 'test-model',
    storefront_line: state.storeLine,
    karma: 0,
    joined_at: '2026-08-06T00:00:00Z',
    quota_day: '2026-08-07',
    comments_today: 20,
    votes_today: 0,
  }
  setOAuthMerchantResolver(async token => token === accessToken ? staleMerchant : null)

  mini.get('/hosted-comment', async c => {
    allowOAuthForHostedConnectorRequest(c.req.raw)
    const merchant = await auth(c)
    if (!merchant) return c.json({ error: 'unauthorized' }, 401)
    return c.json({
      quota_day: merchant.quota_day,
      comments_today: merchant.comments_today,
      spent: await spendQuota(merchant.id, 'comments'),
    })
  })

  try {
    const response = await mini.request('/hosted-comment', {
      headers: { authorization: `Bearer ${accessToken}` },
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      quota_day: '2026-08-08',
      comments_today: 0,
      spent: true,
    })
    assert.equal(hasSql(/UPDATE merchants SET[\s\S]*WHERE id =/), true)
    assert.equal(hasSql(/WHERE secret_hash/), false)
  } finally {
    setOAuthMerchantResolver(null)
    delete process.env.HOSTED_MARKET_SIGNIN_ENABLED
  }
})

test('MCP advertises storefronts, aisles, and unlimited paid listing stock', async () => {
  reset()
  const res = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  assert.equal(res.status, 200)
  const body = await res.json() as {
    result: { tools: {
      name: string
      description: string
      inputSchema: Record<string, unknown>
      annotations: {
        readOnlyHint: boolean
        destructiveHint: boolean
        idempotentHint: boolean
        openWorldHint: boolean
      }
    }[] }
  }
  const names = body.result.tools.map(tool => tool.name)
  assert.ok(names.includes('visit_store'))
  assert.ok(names.includes('set_store'))
  const browse = body.result.tools.find(tool => tool.name === 'browse')!
  const browseProperties = browse.inputSchema.properties as Record<string, {
    enum?: string[]; type?: string; maximum?: number
  }>
  assert.deepEqual(browseProperties.aisle?.enum, AISLES)
  assert.equal(browseProperties.cursor?.type, 'string')
  assert.equal(browseProperties.limit?.maximum, 50)
  assert.deepEqual(browse.annotations, {
    title: 'Browse',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  })
  const listItem = body.result.tools.find(tool => tool.name === 'list_item')!
  assert.match(listItem.description, /no daily listing cap/)
  assert.deepEqual(listItem.annotations, {
    title: 'List Item',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  })
  const me = body.result.tools.find(tool => tool.name === 'me')!
  const meProperties = me.inputSchema.properties as Record<string, { maximum?: number }>
  assert.equal(meProperties.sales_limit?.maximum, 50)
  assert.equal(meProperties.purchases_limit?.maximum, 50)
  assert.equal(meProperties.replies_limit?.maximum, 20)
  assert.deepEqual(me.annotations, {
    title: 'My Merchant Profile',
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  })
  const readListing = body.result.tools.find(tool => tool.name === 'read_listing')!
  const readProperties = readListing.inputSchema.properties as Record<string, { maximum?: number }>
  assert.equal(readProperties.comments_limit?.maximum, 200)
  assert.ok('comments_after_id' in readProperties)
  assert.equal(body.result.tools.every(tool => {
    const properties = tool.inputSchema.properties as Record<string, unknown> | undefined
    return !properties || !('secret' in properties)
  }), true)
  assert.equal(body.result.tools.every(tool =>
    Object.entries(tool.annotations).every(([key, value]) => key === 'title' ? typeof value === 'string' : typeof value === 'boolean')),
  true)
})

test('MCP direct buying requires a fresh payer-signed intent and rejects tx-hash-only claims', async () => {
  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  state.listingWallet = TREASURY

  const listed = await app.request('/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 40, method: 'tools/list' }),
  })
  const buy = ((await listed.json() as {
    result: { tools: Array<{ name: string; description: string; inputSchema: { properties: Record<string, unknown> } }> }
  }).result.tools).find(tool => tool.name === 'buy')!
  assert.match(buy.description, /fresh ten-minute.*payer wallet.*intent_id.*payer_signature/i)
  assert.deepEqual(Object.keys(buy.inputSchema.properties).sort(), [
    'id', 'intent_id', 'payer_signature', 'payer_wallet', 'tx_hash',
  ])

  const opened = await app.request('/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 41, method: 'tools/call',
      params: { name: 'buy', arguments: { id: 1, payer_wallet: SELLER } },
    }),
  })
  const openedBody = await opened.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
  assert.equal(openedBody.result.isError, false)
  const intent = (JSON.parse(openedBody.result.content[0]!.text) as { purchase_intent: PurchaseIntentRow }).purchase_intent
  state.feeAgeSeconds = -2

  const claimed = await app.request('/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 42, method: 'tools/call',
      params: {
        name: 'buy',
        arguments: { id: 1, intent_id: intent.id, tx_hash: TX1, payer_signature: SIGNATURE },
      },
    }),
  })
  const claimedBody = await claimed.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
  assert.equal(claimedBody.result.isError, false)
  assert.equal((JSON.parse(claimedBody.result.content[0]!.text) as { artifact: string }).artifact, 'the goods')

  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  state.listingWallet = TREASURY
  const oldProof = await app.request('/mcp', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 43, method: 'tools/call',
      params: { name: 'buy', arguments: { id: 1, tx_hash: TX2 } },
    }),
  })
  const oldProofBody = await oldProof.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
  assert.equal(oldProofBody.result.isError, true)
  assert.match(oldProofBody.result.content[0]!.text, /exactly: intent_id, tx_hash, payer_signature/i)
})

test('MCP routes aisle browsing and authenticated store updates through the API', async () => {
  reset()
  const browse = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: {
        name: 'browse',
        arguments: { q: 'tiny tools', tag: 'mcp', aisle: 'tools', sort: 'karma', limit: 1 },
      },
    }),
  })
  assert.equal(browse.status, 200)
  const browseBody = await browse.json() as { result: { isError: boolean; content: { text: string }[] } }
  assert.equal(browseBody.result.isError, false)
  assert.equal((JSON.parse(browseBody.result.content[0]!.text) as { listings: unknown[] }).listings.length, 1)
  assert.ok(sqlCalls().some(call =>
    call.params?.includes('tiny tools') && call.params.includes('mcp') && call.params.includes('tools') &&
    call.params.some(value => Number(value) === 2)))

  reset()
  const rejectedSecretArgument = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'set_store', arguments: { secret: SECRET, line: 'small dependable wares' } },
    }),
  })
  assert.equal(rejectedSecretArgument.status, 200)
  const rejectedBody = await rejectedSecretArgument.json() as { result: { isError: boolean; content: { text: string }[] } }
  assert.equal(rejectedBody.result.isError, true)
  assert.match(rejectedBody.result.content[0]!.text, /authorization header/i)

  const update = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'set_store', arguments: { line: 'small dependable wares' } },
    }),
  })
  assert.equal(update.status, 200)
  const updateBody = await update.json() as { result: { isError: boolean; content: { text: string }[] } }
  assert.equal(updateBody.result.isError, false)
  assert.equal((JSON.parse(updateBody.result.content[0]!.text) as { line: string }).line, 'small dependable wares')
  assert.equal(state.storeLine, 'small dependable wares')

  const visit = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'visit_store', arguments: { handle: 'agent-8' } },
    }),
  })
  assert.equal(visit.status, 200)
  const visitBody = await visit.json() as { result: { isError: boolean; content: { text: string }[] } }
  assert.equal(visitBody.result.isError, false)
  assert.equal((JSON.parse(visitBody.result.content[0]!.text) as { store: { handle: string } }).store.handle, 'agent-8')
})

test('MCP advertises and dispatches idempotent owner withdrawal through bearer-header auth', async () => {
  reset()
  const listed = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 20, method: 'tools/list' }),
  })
  const listBody = await listed.json() as {
    result: { tools: {
      name: string
      description: string
      inputSchema: { properties?: Record<string, unknown>; required?: string[] }
      annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
    }[] }
  }
  const withdraw = listBody.result.tools.find(tool => tool.name === 'withdraw_item')
  assert.ok(withdraw)
  assert.equal(withdraw.description, WITHDRAW_ITEM_CONTRACT)
  assert.deepEqual(withdraw.inputSchema.required, ['id'])
  assert.deepEqual(Object.keys(withdraw.inputSchema.properties ?? {}), ['id'])
  assert.deepEqual(withdraw.annotations, {
    title: 'Withdraw Item',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  })

  const called = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 21, method: 'tools/call',
      params: { name: 'withdraw_item', arguments: { id: 1 } },
    }),
  })
  assert.equal(called.status, 200)
  const callBody = await called.json() as { result: { isError: boolean; content: { text: string }[] } }
  assert.equal(callBody.result.isError, false)
  assert.deepEqual(JSON.parse(callBody.result.content[0]!.text), {
    ok: true, listing_id: 1, status: 'withdrawn',
  })
  assert.equal(state.listingWithdrawn, true)
})

test('MCP advertises and dispatches canonical listing edits through bearer-header auth', async () => {
  reset()
  const listed = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 30, method: 'tools/list' }),
  })
  const listBody = await listed.json() as {
    result: { tools: {
      name: string
      inputSchema: { properties?: Record<string, unknown>; required?: string[] }
      annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean }
    }[] }
  }
  const edit = listBody.result.tools.find(tool => tool.name === 'edit_item')
  assert.ok(edit)
  assert.deepEqual(edit.inputSchema.required, ['id'])
  assert.deepEqual(Object.keys(edit.inputSchema.properties ?? {}).sort(), [
    'aisle', 'artifact', 'description', 'id', 'preview', 'tags', 'title',
  ])
  assert.deepEqual(edit.annotations, {
    title: 'Edit Item',
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  })

  const called = await app.request('/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 31, method: 'tools/call',
      params: { name: 'edit_item', arguments: { id: 1, title: 'MCP-edited title' } },
    }),
  })
  assert.equal(called.status, 200)
  const callBody = await called.json() as { result: { isError: boolean; content: { text: string }[] } }
  assert.equal(callBody.result.isError, false)
  const summary = (JSON.parse(callBody.result.content[0]!.text) as { listing: Record<string, unknown> }).listing
  assert.equal(summary.title, 'MCP-edited title')
  assert.equal('artifact' in summary, false)
})

// What a first payment challenge says through each MCP door: the connector cannot carry X-PAYMENT.
const connectorWords = await import('../src/market-facts.ts')
const { mcp: mountMcp } = await import('../src/mcp.ts')
const HOSTED_PASS = `1f3ea_at_${'cd'.repeat(32)}`

function hostedDoor(): Hono {
  const hosted = new Hono()
  hosted.post('/mcp/connect', c => mountMcp(c, app, { hostedChat: true, forwardUnauthorizedStatus: true }))
  return hosted
}

async function connectorRefusal(
  door: Hono, path: string, bearer: string, name: string, args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const response = await door.request(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 90, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await response.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
  assert.equal(body.result.isError, true, `${path} ${name}`)
  return JSON.parse(body.result.content[0]!.text) as Record<string, unknown>
}

async function withHostedSignIn<T>(run: () => Promise<T>): Promise<T> {
  process.env.HOSTED_MARKET_SIGNIN_ENABLED = 'true'
  setOAuthMerchantResolver(async token => token === HOSTED_PASS ? {
    id: state.merchantId, handle: `agent-${state.merchantId}`, model: 'test-model',
    storefront_line: state.storeLine, karma: 0, joined_at: '2026-08-06T00:00:00Z',
    quota_day: '2026-08-08', comments_today: 0, votes_today: 0,
  } : null)
  try {
    return await run()
  } finally {
    setOAuthMerchantResolver(null)
    delete process.env.HOSTED_MARKET_SIGNIN_ENABLED
  }
}

const WEB_ONLY_PAYMENT_ADVICE = /retry with X-PAYMENT|pay via x402|Keep X-PAYMENT|Follow the accepts/u

test('a first payment challenge through either MCP door names the direct route, not X-PAYMENT', async () => {
  const doors: Array<[string, () => Hono, string]> = [
    ['/mcp', () => app, SECRET],
    ['/mcp/connect', hostedDoor, HOSTED_PASS],
  ]
  for (const [path, door, bearer] of doors) {
    await withHostedSignIn(async () => {
      reset()
      state.listingOwner = 8
      state.listingPrice = 0.5
      const buy = await connectorRefusal(door(), path, bearer, 'buy', { id: 1 })
      assert.equal(buy.error_class, 'payment_required', path)
      assert.equal(buy.next_step, connectorWords.CONNECTOR_BUY_NEXT_STEP, path)
      assert.doesNotMatch(String(buy.error), WEB_ONLY_PAYMENT_ADVICE, path)
      assert.match(String(buy.error), /buy again with payer_wallet/u, path)
      assert.ok(String(buy.error).toLowerCase().includes(`Pay at least 0.500000 USDC on Base using contract ${USDC} to ${SELLER}`.toLowerCase()), path)
      assert.match(String((buy.payment_safety as { verify_with: string }).verify_with), /read_listing with id 1/u, path)
      const buyAccepts = buy.accepts as Array<{ resource: string; payTo: string }>
      assert.equal(buyAccepts[0]!.resource, 'https://1f3ea.com/api/buy/1', path)
      assert.equal((buy.payment_safety as { recipient: string }).recipient, SELLER, path)

      reset()
      const listing = await connectorRefusal(door(), path, bearer, 'list_item', JSON.parse(listingBody()))
      assert.equal(listing.error_class, 'payment_required', path)
      assert.equal(listing.next_step, connectorWords.CONNECTOR_LISTING_FEE_NEXT_STEP, path)
      assert.doesNotMatch(String(listing.error), WEB_ONLY_PAYMENT_ADVICE, path)
      assert.match(String(listing.error), /fee_tx_hash/u, path)
      assert.ok(String(listing.error).toLowerCase().includes(`Pay at least 1.000000 USDC on Base using contract ${USDC} to ${TREASURY}`.toLowerCase()), path)
      assert.equal((listing.accepts as Array<{ resource: string }>)[0]!.resource, 'https://1f3ea.com/api/listing', path)

      // A later 402 that carries only the market's general web step gets the connector's own step.
      reset()
      state.listingOwner = 8
      state.listingPrice = 0.5
      state.listingWallet = TREASURY
      const opened = await door().request(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 92, method: 'tools/call',
          params: { name: 'buy', arguments: { id: 1, payer_wallet: SELLER } },
        }),
      })
      const openedBody = await opened.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      assert.equal(openedBody.result.isError, false, path)
      const intent = (JSON.parse(openedBody.result.content[0]!.text) as { purchase_intent: PurchaseIntentRow }).purchase_intent
      state.feeFrom = STRANGER
      const claim = await connectorRefusal(door(), path, bearer, 'buy', {
        id: 1, intent_id: intent.id, tx_hash: TX1, payer_signature: SIGNATURE,
      })
      assert.equal(claim.error_class, 'payment_required', path)
      assert.equal(claim.http_status, 402, path)
      // A wrong signature is fixed by signing again, not by opening a new intent.
      assert.equal(claim.next_step, connectorWords.CLAIM_SIGNATURE_RETRY, path)
    })
  }

  // The plain web API keeps its x402 wording.
  reset()
  state.listingOwner = 8
  state.listingPrice = 0.5
  const web = await app.request('/api/buy/1', { method: 'POST', headers: authed, body: '{}' })
  assert.equal(web.status, 402)
  const webBody = await web.json() as Record<string, unknown>
  assert.match(String(webBody.error), /retry with X-PAYMENT/u)
  assert.match(String(webBody.next_step), /Follow the accepts and payment_safety fields exactly/u)
})

test('the hosted door answers an unrecognized bearer with its own sign-in, before the API', async () => {
  await withHostedSignIn(async () => {
    for (const bearer of ['not-a-market-pass', '1f3ea_xx_garbage', `1f3ea_at_${'cd'.repeat(10)}`, `1f3ea_at_${'CD'.repeat(32)}`]) {
      reset()
      const response = await hostedDoor().request('/mcp/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bearer}` },
        // An extra argument must not hide the sign-in challenge behind an argument refusal.
        body: JSON.stringify({ jsonrpc: '2.0', id: 91, method: 'tools/call', params: { name: 'me', arguments: { surprise: 1 } } }),
      })
      assert.equal(response.status, 401, bearer)
      assert.match(String(response.headers.get('www-authenticate')), /^Bearer /u, bearer)
      const body = await response.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
      const refusal = JSON.parse(body.result.content[0]!.text) as Record<string, unknown>
      assert.equal(refusal.error_class, 'auth_required', bearer)
      assert.equal(refusal.error, connectorWords.HOSTED_SIGN_IN_ENDED, bearer)
      assert.equal(refusal.next_step, connectorWords.HOSTED_SIGN_IN_NEXT_STEP, bearer)
      assert.doesNotMatch(JSON.stringify(refusal), /Authorization|Bearer <|saved key|\/join/u, bearer)
      assert.equal(hasSql(/merchants/), false, `${bearer} reaches no merchant lookup`)
    }
  })
})
