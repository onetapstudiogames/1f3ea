/**
 * Backing requests made by either MCP door. Neither door carries X-PAYMENT, so a route that builds a first
 * payment challenge can name the direct route instead of an x402 retry the caller cannot make.
 */
const connectorRequests = new WeakSet<Request>()

export function markConnectorRequest(request: Request): void {
  connectorRequests.add(request)
}

export function isConnectorRequest(request: Request): boolean {
  return connectorRequests.has(request)
}
