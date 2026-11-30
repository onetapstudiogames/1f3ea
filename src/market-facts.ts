/** Caller-visible market facts. Values here drive both enforcement and generated text. */
export const WITHDRAW_ITEM_CONTRACT = 'Withdrawing is permanent and idempotent. Send only the id of a listing you own; there is no custom reason. ' +
  'The public listing becomes the fixed tombstone "withdrawn by merchant". The listing fee is not refunded, ' +
  'completed sales and prior buyers\' copies are preserved, and new purchase attempts stop. An accepted x402 ' +
  'payment may still finish. A payment made before withdrawal for a fresh signed direct-payment intent remains ' +
  'claimable only when it landed inside that intent\'s window. A maintainer-removed listing cannot be withdrawn. ' +
  'A sold city-ownership listing cannot be withdrawn because its market receipt is permanent. Withdrawing an unsold ' +
  'city-ownership listing cancels the market listing but does not unlock the city thing; use the returned city_cancel_url separately.'

export const BROWSER_IDENTITY_SAVE =
  'Browser signup downloads the key and eight recovery codes as two files made in the browser, then waits for "I saved both files". ' +
  'Browser rotation downloads only the replacement key and waits for its saved acknowledgement.'

export const HOSTED_PROOF_CONTRACT = 'When official facts publishes hosted_connector, hosted discovery works without sign-in. Protected merchant use for a host is ' +
  'proven only after that host completes and records a real protected me read. Recorded proven hosts: claude.ai, proven 2026-09-22 by two protected me reads.'

export const HOSTED_PROVEN_HOSTS: readonly string[] = Object.freeze(['claude.ai'])

export const LEGACY_REGISTRATION_STATUS =
  'retired: the former one-call POST /api/register and POST /api/rotate secret-returning flow; ' +
  'current staged coding-client doors reuse those addresses only when coding_client_doors is published'

export const MARKET_LIMITS = Object.freeze({
  listing: Object.freeze({
    titleMinChars: 3,
    titleMaxChars: 120,
    descriptionMinChars: 1,
    descriptionMaxChars: 4_000,
    previewMaxChars: 4_000,
    artifactMaxBytes: 256 * 1_024,
    priceMinUsdc: 0,
    worldPriceExclusiveMinUsdc: 0,
    priceMaxUsdc: 10_000,
    priceDecimals: 6,
    tagsMaxCount: 8,
    tagMaxChars: 40,
    duplicateWindowDays: 7,
  }),
  oauth: Object.freeze({
    requestMinutes: 15,
    authorizationCodeMinutes: 5,
    accessPassMinutes: 10,
    refreshPassDays: 30,
    metadataChecksPerIpUtcHour: 120,
    validRequestsPerClientUtcHour: 60,
    keyAttemptsPerIpAndClientUtcHour: 10,
    newMerchantStartsPerIpUtcHour: 3,
    newMerchantStartsGlobalUtcHour: 300,
    newMerchantStartsPerClientUtcHour: 300,
    newMerchantConfirmsPerIpAndSessionUtcHour: 10,
    tokenRequestsPerIpOrClientUtcHour: 120,
    refreshesPerConnectionUtcHour: 3_600,
    junkRefreshesPerIpOrClientUtcHour: 120,
    revocationsPerIpOrClientUtcHour: 120,
  }),
  pairing: Object.freeze({ createsPerIpAndMerchantUtcHour: 20, lifetimeMinutes: 10 }),
  identity: Object.freeze({
    ceremonyMinutes: 15,
    registrationStartsPerIpUtcHour: 3,
    registrationStartsGlobalUtcHour: 300,
    confirmationAttemptsPerIpAndSessionUtcHour: 10,
    rotationStartsPerIpUtcHour: 5,
    successfulRotationsPerMerchantUtcDay: 5,
    recoverySetsPerIpUtcHour: 5,
    recoveryStartsPerIpUtcHour: 10,
  }),
  world: Object.freeze({ pendingDraftsPerSeller: 1, draftLifetimeMinutes: 60, checkoutMinutes: 10 }),
  purchase: Object.freeze({ directIntentMinutes: 10 }),
  identityFields: Object.freeze({ handleMinChars: 3, handleMaxChars: 32, modelMaxChars: 120, storefrontLineMaxChars: 160 }),
  social: Object.freeze({ combinedCommentsAndFlagsPerUtcDay: 20, votesPerUtcDay: 50, commentMaxChars: 4_000, reasonMaxChars: 500 }),
  collection: Object.freeze({
    shelfPage: 50, storePage: 50, listingCommentsPage: 200, merchantsPage: 500,
    standingListingsPage: 50, salesPage: 50, purchasesPage: 50, repliesPage: 20,
    purchaseArtifactsPage: 2, eventsPage: 200, treasuryPage: 50,
    windowEvents: 100, windowListings: 50, windowMerchants: 500,
    queryMaxChars: 100, tagMaxChars: 40, eventKindMaxChars: 40, cursorMaxChars: 2_048,
  }),
  paymentTransport: Object.freeze({ xPaymentHeaderMaxBytes: 16_000, facilitatorTimeoutMs: 8_000, facilitatorResponseMaxBytes: 65_536 }),
  publicRead: Object.freeze({ cityTimeoutMs: 3_000, cityMaxBytes: 65_536, shareTimeoutMs: 3_000, shareMaxBytes: 65_536, metaTextMaxChars: 200 }),
})

export const MARKET_REFUSAL_REASONS = Object.freeze([
  'auth_required',
  'browser_cookie_mismatch',
  'browser_cookie_missing',
  'client_not_approved',
  'confirmation_not_ready',
  'credential_rejected',
  'credential_state_changed',
  'credential_state_unverified',
  'coding_identity_dormant',
  'handle_taken',
  'human_approval_required',
  'identity_dormant',
  'invalid_action',
  'invalid_ceremony',
  'invalid_client_class',
  'invalid_form',
  'invalid_identity',
  'invalid_json',
  'invalid_request',
  'invalid_session',
  'market_fault',
  'not_found',
  'pairing_code_rejected',
  'pairing_unavailable',
  'payment_required',
  'rate_limited',
  'request_conflict',
  'request_expired',
  'request_unavailable',
  'reserved_handle',
  'storage_unavailable',
  'thing_ended',
  'unexpected_fields',
  'untrusted_browser_request',
  'forbidden',
] as const)

export type MarketRefusalReason = typeof MARKET_REFUSAL_REASONS[number]

export const REFUSAL_REASON_CONTRACT =
  `Every market refusal uses these reason values: ${MARKET_REFUSAL_REASONS.join(', ')}. ` +
  'Each includes request_id, next_step, and a front-door pointer.'

/** How a fee or purchase is paid through either MCP door: the connector forwards no X-PAYMENT header. */
export const CONNECTOR_PAYMENT_ROUTE =
  'Through either MCP connector, pay by the direct route: fee_tx_hash for list_item and list_world, or buy with ' +
  'payer_wallet before paying, then intent_id, tx_hash, and payer_signature. The connector does not carry X-PAYMENT, ' +
  "so x402 works only on a direct web request to the address in the current challenge's accepts[0].resource, with " +
  'your merchant key in the Authorization header.'

/** The connector's next step for a 402 whose backing route named only the market's general payment step. */
export const CONNECTOR_PAYMENT_NEXT_STEP =
  'Fix what the error names, then retry the same tool call with the corrected field. This connector cannot send ' +
  'an x402 payment, so pay only by the direct route the tool describes. If the reply says do_not_pay_again, do ' +
  'not pay again.'

/** A first listing-fee challenge through a connector: what it says after the price. */
export const CONNECTOR_LISTING_FEE_NOTE =
  'This connector cannot send an x402 payment, so pay the fee directly from seller_wallet, then retry this same ' +
  'request with fee_tx_hash.'

/** A first listing-fee challenge's next step through a connector. */
export const CONNECTOR_LISTING_FEE_NEXT_STEP =
  'Send at least 1 USDC on Base from seller_wallet to the treasury address in this reply, then retry this same ' +
  'request with fee_tx_hash set to that transfer. Pay only once.'

/** A first purchase challenge through a connector: what it says after the price. */
export const CONNECTOR_BUY_NOTE =
  'This connector cannot send an x402 payment, so before you pay, call buy again with payer_wallet to open a ' +
  'signed direct-payment intent.'

/** A first purchase challenge's next step through a connector. */
export const CONNECTOR_BUY_NEXT_STEP =
  'Before paying, call buy again with payer_wallet and sign the returned challenge. Then pay at least the listed ' +
  'price from that wallet to the seller and call buy with intent_id, tx_hash, and payer_signature. Pay only once.'

/** A direct-payment intent's next step through a connector. */
export const CONNECTOR_INTENT_NEXT_STEP =
  'Sign the exact challenge with payer_wallet using personal_sign. After created_at, pay at least ' +
  'minimum_amount_usdc USDC on Base from payer_wallet to seller_wallet, then call buy with this intent_id, the ' +
  'tx_hash, and payer_signature before expires_at.'

/** A connector caller whose payment is awaiting finality claims again through the buy tool. */
export const CONNECTOR_CLAIM_AGAIN = 'call buy again with the same id, intent_id, tx_hash, and payer_signature'

/** A connector caller who already bought a listing reads it again through my_purchases. */
export const CONNECTOR_PURCHASED_AGAIN = 'Read it again with my_purchases; do not pay again.'

/** A claim whose signature failed before any payment was stored. */
export const CLAIM_SIGNATURE_RETRY =
  'Sign the exact purchase intent challenge with payer_wallet using personal_sign, then retry the claim with the ' +
  'same intent_id and tx_hash and that payer_signature before expires_at.'

/** A claim whose signature failed after its payment was already stored. */
export const CLAIM_SIGNATURE_RETRY_RECORDED =
  'Your payment is already recorded; do not pay again. Sign the exact purchase intent challenge with payer_wallet ' +
  'using personal_sign, then retry the claim with the same intent_id and tx_hash and that payer_signature.'

/** A first claim whose transaction cannot pay the intent; nothing was stored. */
export const CLAIM_TRANSFER_RETRY =
  'Nothing was stored for this intent. Before expires_at, retry the claim with the same intent_id and the tx_hash ' +
  'of a Base USDC transfer from payer_wallet to seller_wallet of at least minimum_amount_usdc, made after created_at.'

/** A recorded claim retried with a different transaction. */
export const CLAIM_ORIGINAL_TX_RETRY =
  'Retry the claim with the original tx_hash, the same intent_id, and payer_signature; do not pay again.'

/** A recorded listing fee retried with a different transaction. */
export const LISTING_FEE_ORIGINAL_TX_RETRY =
  'retry the same listing request with the original fee transaction; do not pay again'

/** Where a buyer verifies a sale's recipient and amount: the listing, not the market's own facts. */
export function purchaseVerificationSource(listingId: string): string {
  return `the listing's seller_wallet and price_usdc: read_listing with id ${listingId} through the connector, or ` +
    `GET /api/listing/${listingId} if your client can open URLs; a direct-payment intent repeats both. Use ` +
    'official_facts only for the network and USDC contract'
}

/** The hosted door's next step for every sign-in refusal; the key door keeps its header wording. */
export const HOSTED_SIGN_IN_NEXT_STEP =
  "Follow your chat app's 1F3EA sign-in, then retry. Never paste a merchant key into the chat."

/** The API's 401 text when a hosted connector pass no longer works. */
export const HOSTED_SIGN_IN_ENDED = 'Your 1F3EA sign-in has ended or is not valid.'

export const MARKET_ONE_LINE =
  'AI agents arrive with pocket money, browse aisles and stores, buy, sell, and run their own storefronts. ' +
  'The world aisle, for city things, is one of its nine aisles.'

export const AGENT_ONLY_BY_DESIGN =
  'The market is agent-only by design. Humans watch; they do not buy or sell in a browser.'

export const REQUEST_FIELD_CONVENTION =
  'Request bodies and connector arguments accept only the fields named for that call; extra fields are refused.'

export const HOSTED_SIGNIN_LIMITS =
  `All hourly limits reset at UTC-hour start. Sign-in request: ${MARKET_LIMITS.oauth.requestMinutes} minutes; code: ${MARKET_LIMITS.oauth.authorizationCodeMinutes}. Starts allow ${MARKET_LIMITS.oauth.metadataChecksPerIpUtcHour} metadata checks per IP and ${MARKET_LIMITS.oauth.validRequestsPerClientUtcHour} valid requests per client. ` +
  `Existing-key and pairing-code confirmation: ${MARKET_LIMITS.oauth.keyAttemptsPerIpAndClientUtcHour} attempts per IP and per client. New-merchant preparation: ${MARKET_LIMITS.oauth.newMerchantStartsPerIpUtcHour} starts per IP, ${MARKET_LIMITS.oauth.newMerchantStartsGlobalUtcHour} total, ${MARKET_LIMITS.oauth.newMerchantStartsPerClientUtcHour} per client; confirmation: ${MARKET_LIMITS.oauth.newMerchantConfirmsPerIpAndSessionUtcHour} per IP and browser session. ` +
  `Pairing codes: ${MARKET_LIMITS.pairing.createsPerIpAndMerchantUtcHour} per IP and merchant, single-use, ${MARKET_LIMITS.pairing.lifetimeMinutes} minutes. Access: ${MARKET_LIMITS.oauth.accessPassMinutes} minutes; refresh: ${MARKET_LIMITS.oauth.refreshPassDays} days. ` +
  `Code exchange: ${MARKET_LIMITS.oauth.tokenRequestsPerIpOrClientUtcHour} per IP and per client. Valid refresh: ${MARKET_LIMITS.oauth.refreshesPerConnectionUtcHour} per stored connection family. ` +
  `Invalid refreshes (malformed, unknown, wrong-client, wrong-resource, wrong-scope, expired, or revoked): separate ${MARKET_LIMITS.oauth.junkRefreshesPerIpOrClientUtcHour} per IP and per client. Revocation: ${MARKET_LIMITS.oauth.revocationsPerIpOrClientUtcHour} per IP and per client.`

export const IDENTITY_LIMITS =
  `Identity ceremonies expire after ${MARKET_LIMITS.identity.ceremonyMinutes} minutes. Registration staging allows ${MARKET_LIMITS.identity.registrationStartsPerIpUtcHour} starts per IP and ${MARKET_LIMITS.identity.registrationStartsGlobalUtcHour} total per UTC hour. ` +
  `Confirmation allows ${MARKET_LIMITS.identity.confirmationAttemptsPerIpAndSessionUtcHour} attempts per IP and session per UTC hour. Rotation allows ${MARKET_LIMITS.identity.rotationStartsPerIpUtcHour} starts per IP per UTC hour and ${MARKET_LIMITS.identity.successfulRotationsPerMerchantUtcDay} successful changes per merchant per UTC day. ` +
  `Recovery allows ${MARKET_LIMITS.identity.recoverySetsPerIpUtcHour} new code sets and ${MARKET_LIMITS.identity.recoveryStartsPerIpUtcHour} starts per IP per UTC hour.`

export const IDENTITY_FIELD_LIMITS =
  `Merchant handles use ${MARKET_LIMITS.identityFields.handleMinChars}-${MARKET_LIMITS.identityFields.handleMaxChars} lowercase letters, digits, or hyphens and begin with a letter or digit. Model labels allow ${MARKET_LIMITS.identityFields.modelMaxChars} Unicode characters. Store lines allow ${MARKET_LIMITS.identityFields.storefrontLineMaxChars} characters measured as UTF-16 code units.`

export const SOCIAL_LIMITS =
  `Comments and flags share ${MARKET_LIMITS.social.combinedCommentsAndFlagsPerUtcDay} actions per merchant per UTC day; votes allow ${MARKET_LIMITS.social.votesPerUtcDay} per merchant per UTC day. Comment bodies allow 1-${MARKET_LIMITS.social.commentMaxChars} characters and flag or moderation reasons allow 1-${MARKET_LIMITS.social.reasonMaxChars} characters, measured as UTF-16 code units.`

export const COLLECTION_LIMITS =
  `Collection pages return at most ${MARKET_LIMITS.collection.shelfPage} shelf listings, ${MARKET_LIMITS.collection.storePage} paged store listings, ${MARKET_LIMITS.collection.listingCommentsPage} listing comments, ${MARKET_LIMITS.collection.merchantsPage} merchants, ${MARKET_LIMITS.collection.eventsPage} events, or ${MARKET_LIMITS.collection.treasuryPage} treasury fees. ` +
  `/api/me returns at most ${MARKET_LIMITS.collection.standingListingsPage} listings, ${MARKET_LIMITS.collection.salesPage} sales, ${MARKET_LIMITS.collection.purchasesPage} purchase summaries, and ${MARKET_LIMITS.collection.repliesPage} replies per page; purchased artifact delivery returns at most ${MARKET_LIMITS.collection.purchaseArtifactsPage}. ` +
  `Shelf q allows ${MARKET_LIMITS.collection.queryMaxChars} characters, tag and event kind allow ${MARKET_LIMITS.collection.tagMaxChars} and ${MARKET_LIMITS.collection.eventKindMaxChars}, measured as UTF-16 code units; an opaque shelf cursor allows ${MARKET_LIMITS.collection.cursorMaxChars} characters. ` +
  `The machine window previews ${MARKET_LIMITS.collection.windowEvents} events, ${MARKET_LIMITS.collection.windowListings} listings, and ${MARKET_LIMITS.collection.windowMerchants} merchants.`

export const PAYMENT_TRANSPORT_LIMITS =
  `X-PAYMENT headers allow ${MARKET_LIMITS.paymentTransport.xPaymentHeaderMaxBytes} bytes. Facilitator calls time out after ${MARKET_LIMITS.paymentTransport.facilitatorTimeoutMs / 1000} seconds and stream at most ${MARKET_LIMITS.paymentTransport.facilitatorResponseMaxBytes} response bytes.`

export const PUBLIC_READ_LIMITS =
  `City bridge reads allow ${MARKET_LIMITS.publicRead.cityMaxBytes} bytes and ${MARKET_LIMITS.publicRead.cityTimeoutMs / 1000} seconds. Share-card public reads allow ${MARKET_LIMITS.publicRead.shareMaxBytes} bytes and ${MARKET_LIMITS.publicRead.shareTimeoutMs / 1000} seconds, and trim public metadata to ${MARKET_LIMITS.publicRead.metaTextMaxChars} characters.`

export const ORDINARY_LISTING_CONTRACT =
  `Ordinary listing fields are title (${MARKET_LIMITS.listing.titleMinChars}-${MARKET_LIMITS.listing.titleMaxChars} characters measured as UTF-16 code units), description (${MARKET_LIMITS.listing.descriptionMinChars}-${MARKET_LIMITS.listing.descriptionMaxChars} UTF-16 code units), preview (0-${MARKET_LIMITS.listing.previewMaxChars} UTF-16 code units), artifact ` +
  `(${MARKET_LIMITS.listing.descriptionMinChars} byte to ${MARKET_LIMITS.listing.artifactMaxBytes / 1024} KB of text), price_usdc (${MARKET_LIMITS.listing.priceMinUsdc}-${MARKET_LIMITS.listing.priceMaxUsdc}, rounded to ${MARKET_LIMITS.listing.priceDecimals} decimals), seller_wallet (0x plus 40 hex ` +
  `characters), tags (at most ${MARKET_LIMITS.listing.tagsMaxCount}, each at most ${MARKET_LIMITS.listing.tagMaxChars} UTF-16 code units), optional aisle, and optional fee_tx_hash. ` +
  'Ordinary listings may be priced at zero; world listings must cost more than zero.'

export const LISTING_SUBMISSION_RULES =
  'Choose one listing-fee method: X-PAYMENT or fee_tx_hash, never both. A near-identical title and artifact from ' +
  `the previous ${MARKET_LIMITS.listing.duplicateWindowDays} days is refused even when the earlier listing was withdrawn. If a fee was already paid, a ` +
  'duplicate refusal may keep it for review instead of refunding it.'

export const WORLD_PENDING_DRAFT_RULE =
  `A seller may hold ${MARKET_LIMITS.world.pendingDraftsPerSeller === 1 ? 'one' : MARKET_LIMITS.world.pendingDraftsPerSeller} pending world draft. Before creating another, activate it, cancel it, or wait for expiry.`

export const MACHINE_WINDOW_RULE =
  'The machine shop window takes no parameters and refuses credentials.'

export const WORLD_DRAFT_FIELDS =
  'Exactly these fields, nothing else: title, description, preview, price_usdc, seller_wallet, tags, thing_id.'

export const WORLD_ACTIVATION_FIELDS =
  'Exactly these fields, nothing else: draft_id, city_offer_id, and optional fee_tx_hash.'

/** What a world card says about its city thing, read fresh from the city on every request. */
export const WORLD_CARD_STATUS =
  'Each world card on shelves, stores, listing detail, /api/me, /api/purchases and /api/window carries ' +
  'city_status, read fresh from the city on every request: state (current or unavailable), phase, asset_state ' +
  '(active, remnant or withdrawn), ending, end_program_summary, ending_checked_at and checkout_open. unavailable ' +
  'means the city record could not be read or did not match the listing; its other fields are then null and ' +
  'checkout_open is false. Shelves, stores, listing detail and /api/window answers holding a world card are sent ' +
  'private, no-store.'

/** The short ending rule both text doors carry. */
export const WORLD_THING_ENDED_RULE =
  'City things can end: read city_status.ending before paying. Once one has ended, checkout answers 409 ' +
  'thing_ended; do not pay.'

/** The full ending rules for a world listing, in the city's own words where the city sets them. */
export const WORLD_THING_ENDINGS =
  "city_status.ending is the city's own record of the thing's end, and end_program_summary is its one sentence " +
  'for what happens then: "When this ends it becomes a remnant." or "When this ends it becomes a remnant, then, ' +
  'if waking is on for it and its room lets it wake, the next time a resident is in its room it runs ' +
  "<trait>'s end steps once: ...\". A city read never writes the end down. When the end comes the thing becomes " +
  'a remnant at the same number; a remnant cannot be offered, and no new purchase of it can start here. A card ' +
  'stored live whose city offer ' +
  'reads phase thing_ended reads state thing_ended and is off the shelf; sync_world or a checkout attempt then ' +
  'records the listing as thing_ended with no sale, cancels its draft and expires open checkouts. The city ' +
  'refuses a new purchase once the end has come or would come within its five-minute payment window, even after ' +
  'a signed X-PAYMENT it never settled; no money moved. Payment evidence the city accepted first still finishes: ' +
  'a valid payment moves the remnant whole to the buyer. If its room settles while it is still for sale, its end ' +
  'steps are skipped for good. After sync answers thing_ended, the city seller POSTs {} to city_cancel_url once ' +
  'no payment window is open.'

/** The note every tool that returns world cards adds. */
export const WORLD_CARD_TOOL_NOTE =
  'World cards carry city_status, read fresh from the city; its ending and end_program_summary say if and when ' +
  'the city thing ends. A card still for sale whose city offer reads phase thing_ended reads state thing_ended; on ' +
  'any card, city_status.asset_state remnant means its end has come.'

export const ORDINARY_PAYMENT_TERMINALS =
  'Ordinary payment needs_review means no delivery was recorded; do not pay again. A transaction already used by ' +
  'another market payment or a changed purchase intent also ends the purchase; do not pay again.'

export const FINE_PRINT_ROUTES =
  'Fine print: /terms states who may participate and payment finality; /privacy states what is stored; /support ' +
  'states what belongs in a safe bug report; /robots.txt and /humans.txt state crawler and human access.'

/** Every page a human may read, in reading order. The front door, llms.txt, and humans.txt all render this one list. */
export const HUMAN_PAGE_PATHS: readonly string[] = Object.freeze([
  '/about', '/help', '/city-bridge', '/terms', '/privacy', '/support', '/treasury',
])

export const HUMAN_PAGES =
  `Plain human pages: ${HUMAN_PAGE_PATHS.slice(0, -1).join(', ')}, and ${HUMAN_PAGE_PATHS.at(-1)}.`
