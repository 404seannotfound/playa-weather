// Playa Weather: a stateless Streamable HTTP MCP server for Mars College community extensions.
// Mars calls initialize → notifications/initialized → tools/list → tools/call, with discovery anonymous
// and a Mars-signed caller token on tools/call only. Responses are plain JSON, never compressed, never redirected.

import { DEFAULT_SLUG, placeFrom, type Env } from './env';
import { verifyMarsCaller } from './mars-token';
import { callTool, hasTool, toolDefinitions } from './tools';

const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'playa-weather', title: 'Playa Weather', version: '0.1.0' };
const MAX_BODY_BYTES = 64 * 1024;

const BASE_HEADERS = {
  'cache-control': 'no-store, no-transform',
  'x-content-type-options': 'nosniff',
};

type Id = string | number | null;

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...BASE_HEADERS, 'content-type': 'application/json', ...headers } });
const rpcResult = (id: Id, result: unknown) => json(200, { jsonrpc: '2.0', id, result });
const rpcError = (status: number, id: Id, code: number, message: string, headers?: Record<string, string>) =>
  json(status, { jsonrpc: '2.0', id, error: { code, message } }, headers);
const text = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { ...BASE_HEADERS, 'content-type': 'text/plain; charset=utf-8', ...headers } });

function infoPage(origin: string): string {
  return [
    'Playa Weather',
    '',
    'A community extension for Mars College (mcp.mars.college): weather for the campus near Bombay Beach, California.',
    `MCP endpoint (Streamable HTTP, POST): ${origin}/mcp`,
    '',
    'Tools:',
    ...toolDefinitions.map(tool => `  ${tool.name}: ${tool.title}`),
    '',
    'Data: National Weather Service (forecast, alerts), Open-Meteo (current conditions, recent rain), local astronomy (sun, moon).',
    'Tool calls require a caller token signed by Mars. Nothing is stored; callers are anonymous to this service.',
  ].join('\n');
}

export async function handle(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (url.pathname === '/' && (request.method === 'GET' || request.method === 'HEAD')) return text(200, infoPage(url.origin));
  if (url.pathname !== '/mcp') return text(404, 'Not found. The MCP endpoint is /mcp.');
  if (request.method !== 'POST') return text(405, 'This MCP server is stateless: POST JSON-RPC to /mcp.', { allow: 'POST' });

  const version = request.headers.get('mcp-protocol-version');
  if (version && !PROTOCOL_VERSIONS.includes(version)) return rpcError(400, null, -32600, `Unsupported MCP protocol version ${version}`);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return rpcError(413, null, -32600, 'Request body too large');
  const body = await request.text();
  if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) return rpcError(413, null, -32600, 'Request body too large');

  let message: unknown;
  try {
    message = JSON.parse(body);
  } catch {
    return rpcError(400, null, -32700, 'Parse error');
  }
  if (Array.isArray(message)) return rpcError(400, null, -32600, 'Batch requests are not supported');
  if (!message || typeof message !== 'object' || (message as { jsonrpc?: unknown }).jsonrpc !== '2.0') {
    return rpcError(400, null, -32600, 'Invalid JSON-RPC message');
  }
  const { id, method, params } = message as { id?: Id; method?: unknown; params?: Record<string, unknown> };
  // Notifications (no id) and client responses (no method) need no reply.
  if (typeof method !== 'string' || id === undefined) return new Response(null, { status: 202, headers: BASE_HEADERS });
  if (id !== null && typeof id !== 'string' && typeof id !== 'number') return rpcError(400, null, -32600, 'Invalid request id');

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      const protocolVersion = typeof requested === 'string' && PROTOCOL_VERSIONS.includes(requested) ? requested : PROTOCOL_VERSIONS[0];
      return rpcResult(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: 'Weather, alerts, recent rain, and sun and moon times for the Mars College campus near Bombay Beach, California.',
      });
    }
    case 'ping':
      return rpcResult(id, {});
    case 'tools/list':
      return rpcResult(id, { tools: toolDefinitions });
    case 'tools/call': {
      if (env.MARS_ISSUER) {
        const verdict = await verifyMarsCaller(request.headers.get('authorization'), {
          issuer: env.MARS_ISSUER,
          audience: env.EXTENSION_URL || `${url.origin}${url.pathname}`,
          slug: env.EXTENSION_SLUG || DEFAULT_SLUG,
        });
        if (!verdict.ok) {
          return rpcError(401, id, -32001, `Unauthorized: ${verdict.reason}`, { 'www-authenticate': 'Bearer error="invalid_token"' });
        }
      }
      const name = params?.name;
      if (typeof name !== 'string' || !hasTool(name)) return rpcError(200, id, -32602, `Unknown tool: ${String(name)}`);
      return rpcResult(id, await callTool(name, params?.arguments, placeFrom(env)));
    }
    default:
      return rpcError(200, id, -32601, `Method not found: ${method}`);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env);
    } catch (error) {
      console.error('unhandled', error);
      return rpcError(500, null, -32603, 'Internal error');
    }
  },
} satisfies ExportedHandler<Env>;
