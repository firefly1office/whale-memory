import { readEnv } from './env.js'

// Bearer auth for the local review model. The token is only sent to the port
// named in THEN_LATER_LOCAL_RECALL_PORT, so a --port pointing elsewhere never receives it.
export function modelHeaders(port) {
  const headers = { 'Content-Type': 'application/json' }
  const token = readEnv('LOCAL_RECALL_TOKEN')
  if (Number(readEnv('LOCAL_RECALL_PORT')) === port && token) {
    return { ...headers, Authorization: 'Bearer ' + token }
  }
  return headers
}
