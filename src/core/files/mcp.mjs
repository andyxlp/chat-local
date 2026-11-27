import { createHash } from 'node:crypto'
import { toNodeHandler } from '@modelcontextprotocol/node'
import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server'
import { WorkspaceConflict } from './workspace.mjs'
import { workspaceDenial } from '../policy/workspace.mjs'

const path = { type: 'string', minLength: 1, maxLength: 128 }
const schema = fields => fromJsonSchema({
  type: 'object', additionalProperties: false, required: Object.keys(fields), properties: fields,
})
const failure = code => ({ isError: true, content: [{ type: 'text', text: code }], structuredContent: { code } })
const hash = content => createHash('sha256').update(content).digest('hex')

export function workspaceHandler(workspace, grant, state, pauseSignal) {
  return toNodeHandler(createMcpHandler(() => {
    const server = new McpServer({ name: 'ChatLocal', version: '0.0.0' })
    const gate = (capability, operation) => async (args, extra) => {
      const denial = workspaceDenial({
        grant, state, workspaceId: workspace.id, capability, now: Date.now(),
      })
      if (denial) return failure(denial)
      try {
        const signal = extra.signal ? AbortSignal.any([extra.signal, pauseSignal]) : pauseSignal
        signal.throwIfAborted()
        return await operation(args, signal)
      } catch (error) {
        return failure(error instanceof WorkspaceConflict ? 'VERSION_CONFLICT' : 'FILE_UNAVAILABLE')
      }
    }
    server.registerTool('read_file', {
      description: 'Read a bounded UTF-8 file directly inside the approved workspace.',
      inputSchema: schema({ path }), annotations: { readOnlyHint: true },
    }, gate('read', async (args, signal) => {
      const content = await workspace.read(args.path, signal)
      return { content: [{ type: 'text', text: content }], structuredContent: { sha256: hash(content) } }
    }))
    server.registerTool('write_file', {
      description: 'Create a new UTF-8 file inside the approved workspace.',
      inputSchema: schema({ path, content: { type: 'string', maxLength: 256 * 1024 } }),
      annotations: { readOnlyHint: false, destructiveHint: false },
    }, gate('write', async (args, signal) => {
      await workspace.create(args.path, args.content, signal)
      return { content: [{ type: 'text', text: 'Created file' }], structuredContent: { sha256: hash(args.content) } }
    }))
    return server
  }, { legacy: 'stateless', maxRequestBodySize: 2 * 1024 * 1024 }))
}
