// What the two MCP doors tell a caller about paying and signing in.
// In-memory Hono apps only: no database, wallet, facilitator, or live deployment.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { authRequired } from '../src/core.ts'
import {
  CLAIM_ORIGINAL_TX_RETRY,
  CLAIM_SIGNATURE_RETRY,
  CLAIM_SIGNATURE_RETRY_RECORDED,
  CLAIM_TRANSFER_RETRY,
  CONNECTOR_BUY_NEXT_STEP,
  CONNECTOR_BUY_NOTE,
  CONNECTOR_CLAIM_AGAIN,
  CONNECTOR_INTENT_NEXT_STEP,
  CONNECTOR_PURCHASED_AGAIN,
  CONNECTOR_LISTING_FEE_NEXT_STEP,
  CONNECTOR_LISTING_FEE_NOTE,
  CONNECTOR_PAYMENT_NEXT_STEP,
  CONNECTOR_PAYMENT_ROUTE,
  HOSTED_SIGN_IN_ENDED,
  HOSTED_SIGN_IN_NEXT_STEP,
  LISTING_FEE_ORIGINAL_TX_RETRY,
  purchaseVerificationSource,
} from '../src/market-facts.ts'
import { mcp, type McpOptions } from '../src/mcp.ts'
import { marketRefusalNextStep } from '../src/market-refusal.ts'
import { MCP_TOOLS } from '../src/mcp-tool-catalog.ts'

const ACCESS_TOKEN = `1f3ea_at_${'cd'.repeat(32)}`
const PERMANENT_KEY = `1f3ea_sk_${'ab'.repeat(24)}`
const HOSTED = { hostedChat: true, forwardUnauthorizedStatus: true } as const
const KEY_DOOR_ADVICE = /Authorization|Bearer|saved key|\/join/u

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const description = (name: string) => MCP_TOOLS.find(tool => tool.name === name)?.description ?? ''

function gateway(backing: Hono, options: McpOptions = {}) {
  const app = new Hono()
  app.post('/mcp', c => mcp(c, backing, options))
  return app
}

async function callTool(app: Hono, name: string, args: unknown, authorization?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (authorization) headers.authorization = authorization
  const response = await app.request('/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = await response.json() as { result: { isError: boolean; content: Array<{ text: string }> } }
  assert.equal(body.result.isError, true, name)
  return JSON.parse(body.result.content[0]!.text) as Record<string, unknown>
}

function backingThatRefusesSignIn(): Hono {
  const backing = new Hono()
  backing.get('/api/me', c => authRequired(c))
  backing.get('/api/purchases', c => c.json({ error: 'expired access' }, 401))
  return backing
}

test('the hosted door never tells a chat app to send a merchant key, on every sign-in refusal', async () => {
  const hosted = gateway(backingThatRefusesSignIn(), HOSTED)

  const unsigned = await callTool(hosted, 'me', {})
  const permanentKey = await callTool(hosted, 'me', {}, `Bearer ${PERMANENT_KEY}`)
  const endedPass = await callTool(hosted, 'me', {}, `Bearer ${ACCESS_TOKEN}`)
  const otherBacking401 = await callTool(hosted, 'my_purchases', {}, `Bearer ${ACCESS_TOKEN}`)
  const unrecognized = await callTool(hosted, 'me', {}, 'Bearer not-a-market-pass')
  assert.equal(unrecognized.error, HOSTED_SIGN_IN_ENDED)
  assert.doesNotMatch(JSON.stringify(unrecognized), KEY_DOOR_ADVICE)

  for (const [name, refusal] of [
    ['unsigned', unsigned],
    ['unrecognized bearer', unrecognized],
    ['permanent key', permanentKey],
    ['ended pass through the API 401', endedPass],
    ['other API 401', otherBacking401],
  ] as const) {
    assert.equal(refusal.error_class, 'auth_required', name)
    assert.equal(refusal.next_step, HOSTED_SIGN_IN_NEXT_STEP, name)
  }
  assert.match(HOSTED_SIGN_IN_NEXT_STEP, /chat app's 1F3EA sign-in/u)
  assert.match(HOSTED_SIGN_IN_NEXT_STEP, /never paste a merchant key/iu)
  assert.doesNotMatch(HOSTED_SIGN_IN_NEXT_STEP, KEY_DOOR_ADVICE)

  // The API's own 401 body for a hosted pass that no longer works speaks in sign-in words too.
  assert.equal(endedPass.error, HOSTED_SIGN_IN_ENDED)
  assert.equal(endedPass.http_status, 401)
  assert.doesNotMatch(JSON.stringify(endedPass), KEY_DOOR_ADVICE)
  assert.doesNotMatch(JSON.stringify(unsigned), KEY_DOOR_ADVICE)
})

test('the key door keeps its Authorization header wording', async () => {
  const keyDoor = gateway(backingThatRefusesSignIn())
  const refusal = await callTool(keyDoor, 'me', {})
  assert.equal(refusal.error_class, 'auth_required')
  assert.match(String(refusal.error), /saved key in Authorization: Bearer/u)
  assert.match(String(refusal.next_step), /saved key only in the Authorization header/u)

  const raw = await backingThatRefusesSignIn().request('/api/me')
  const body = await raw.json() as Record<string, unknown>
  assert.equal(raw.status, 401)
  assert.match(String(body.error), /saved key in Authorization: Bearer/u)
})

test('list_item, list_world, and buy say the connectors pay by the direct route only', () => {
  assert.match(CONNECTOR_PAYMENT_ROUTE, /does not carry X-PAYMENT/u)
  assert.match(CONNECTOR_PAYMENT_ROUTE, /fee_tx_hash/u)
  assert.match(CONNECTOR_PAYMENT_ROUTE, /payer_wallet[^.]*intent_id[^.]*tx_hash[^.]*payer_signature/u)
  // x402 goes to the exact web address in the current challenge; a bare /api address does not exist.
  assert.ok(CONNECTOR_PAYMENT_ROUTE.includes(
    "x402 works only on a direct web request to the address in the current challenge's accepts[0].resource, " +
    'with your merchant key in the Authorization header.',
  ))
  assert.doesNotMatch(CONNECTOR_PAYMENT_ROUTE, /1f3ea\.com\/api route/u)
  assert.match(CONNECTOR_PAYMENT_ROUTE, /buy with payer_wallet before paying/u)
  const feeField = JSON.stringify(MCP_TOOLS.find(tool => tool.name === 'list_item')?.inputSchema.properties)
  assert.doesNotMatch(feeField, /alternative to x402/u)
  assert.match(feeField, /from seller_wallet to the treasury; how a connector pays the fee/u)
  assert.match(description('list_item'), /For x402 on the web API/u)
  for (const name of ['list_item', 'list_world', 'buy']) {
    assert.ok(description(name).includes(CONNECTOR_PAYMENT_ROUTE), name)
    assert.ok(Buffer.byteLength(description(name)) <= 4 * 1024, `${name} stays within 4 KiB`)
  }
  assert.doesNotMatch(description('list_item'), /pay them with an x402 client/u)
})

test('edit_item no longer names a bearer secret', () => {
  assert.doesNotMatch(description('edit_item'), /bearer secret|Authorization header/iu)
})

test('a 402 through either door says the connector cannot send an x402 payment', async () => {
  const backing = new Hono()
  backing.post('/api/buy/:id', c => Number(c.req.param('id')) === 1
    ? c.json({ x402Version: 1, error: 'costs $2 USDC', accepts: [] }, 402)
    : c.json({ error: 'proof refused', next_step: 'route-specific recovery' }, 402))

  for (const [options, bearer] of [[{}, PERMANENT_KEY], [HOSTED, ACCESS_TOKEN]] as Array<[McpOptions, string]>) {
    const challenge = await callTool(gateway(backing, options), 'buy', { id: 1 }, `Bearer ${bearer}`)
    assert.equal(challenge.error_class, 'payment_required')
    assert.equal(challenge.next_step, CONNECTOR_PAYMENT_NEXT_STEP)
  }
  // The general step never sends a caller to open a new intent, and never names the web-only header.
  assert.match(CONNECTOR_PAYMENT_NEXT_STEP, /retry the same tool call with the corrected field/u)
  assert.match(CONNECTOR_PAYMENT_NEXT_STEP, /cannot send an x402 payment/u)
  assert.match(CONNECTOR_PAYMENT_NEXT_STEP, /do not pay again/u)
  assert.doesNotMatch(CONNECTOR_PAYMENT_NEXT_STEP, /X-PAYMENT|payer_wallet/u)

  const routeStep = await callTool(gateway(backing), 'buy', { id: 2 })
  assert.equal(routeStep.next_step, 'route-specific recovery')

  // The market's general web payment step, added to every 402 by the API, is replaced by the connector's.
  const general = new Hono()
  general.post('/api/buy/:id', c => c.json({ error: 'proof refused', next_step: marketRefusalNextStep('payment_required') }, 402))
  const replaced = await callTool(gateway(general), 'buy', { id: 3 })
  assert.equal(replaced.next_step, CONNECTOR_PAYMENT_NEXT_STEP)
})

test('the machine index and the spec carry the connector payment and sign-in rules', () => {
  for (const [name, text] of [
    ['llms template', read('src/llms.template.txt')],
    ['llms mirror', read('src/llms.txt')],
    ['door source mirror', read('src/door.ts')],
  ] as const) {
    const flattened = text.replace(/\s+/gu, ' ')
    assert.ok(flattened.includes(CONNECTOR_PAYMENT_ROUTE) || text.includes('{{CONNECTOR_PAYMENT_ROUTE}}'), name)
  }
  const spec = read('docs/SPEC.md').replace(/\s+/gu, ' ')
  assert.ok(spec.includes(CONNECTOR_PAYMENT_ROUTE), 'spec payment route')
  assert.ok(spec.includes(HOSTED_SIGN_IN_NEXT_STEP), 'spec hosted next step')
  const served = {
    CONNECTOR_LISTING_FEE_NOTE, CONNECTOR_LISTING_FEE_NEXT_STEP, CONNECTOR_BUY_NOTE, CONNECTOR_BUY_NEXT_STEP,
    CONNECTOR_INTENT_NEXT_STEP, CONNECTOR_CLAIM_AGAIN, CONNECTOR_PURCHASED_AGAIN, CONNECTOR_PAYMENT_NEXT_STEP,
    CLAIM_SIGNATURE_RETRY, CLAIM_SIGNATURE_RETRY_RECORDED, CLAIM_TRANSFER_RETRY, CLAIM_ORIGINAL_TX_RETRY,
    LISTING_FEE_ORIGINAL_TX_RETRY, HOSTED_SIGN_IN_ENDED,
    PURCHASE_VERIFICATION: purchaseVerificationSource('<id>'),
  }
  for (const [name, words] of Object.entries(served)) assert.ok(spec.includes(words), `spec ${name}`)
  for (const words of [...Object.values(served), CONNECTOR_PAYMENT_ROUTE, HOSTED_SIGN_IN_NEXT_STEP])
    assert.doesNotMatch(words, /flag|safety|security|—|–/iu, words)
  // Connector answers never name the web-only header; the tool description alone explains where x402 works.
  for (const words of Object.values(served)) assert.doesNotMatch(words, /X-PAYMENT|Authorization/u, words)
})
