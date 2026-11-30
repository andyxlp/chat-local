import { request } from 'node:http'

export function requestControl(socketPath, authorization, path, payload) {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath, path, method: payload ? 'POST' : 'GET',
      headers: { authorization, 'content-type': 'application/json' },
    }, async response => {
      try {
        let body = ''
        for await (const chunk of response) body += chunk
        resolve({ status: response.statusCode, body })
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
    req.end(payload ? JSON.stringify(payload) : undefined)
  })
}
