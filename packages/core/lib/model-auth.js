// Bearer auth for the local review model. The token is only sent to the port
// named in WHALE_LOCAL_RECALL_PORT, so a --port pointing elsewhere never receives it.
export function modelHeaders(port) {
  const headers = { 'Content-Type': 'application/json' }
  if (Number(process.env.WHALE_LOCAL_RECALL_PORT) === port && process.env.WHALE_LOCAL_RECALL_TOKEN) {
    return { ...headers, Authorization: 'Bearer ' + process.env.WHALE_LOCAL_RECALL_TOKEN }
  }
  return headers
}
