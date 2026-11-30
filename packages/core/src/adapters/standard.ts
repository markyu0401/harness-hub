import { sanitizeRecordForStorage } from '../secrets.js';
import {
  asStringArray,
  asStringRecord,
  inferAuthType,
  type DialectContext,
  type McpDialectImpl,
  type RawDiscoveredMcp,
} from './dialect.js';
import { resolveEffectiveMcp } from './mcp-config-helper.js';
import type { DesiredMcpEntry } from './types.js';

/**
 * The common `mcpServers` shape shared by Claude Code, Antigravity, Cursor, Gemini CLI and most
 * newer harnesses: `{ command, args, env }` for stdio and `{ <urlKey>, headers }` for remote,
 * optionally tagged with `type`. Configured per harness via the descriptor (`urlKey`, `typeField`).
 */
function buildStandardEntry(entry: DesiredMcpEntry, ctx: DialectContext): Record<string, unknown> {
  const item = resolveEffectiveMcp(entry.item, ctx.harnessId);
  const { urlKey, typeField } = ctx.descriptor.mcp;
  if (item.url) {
    const out: Record<string, unknown> = {};
    if (typeField) out.type = item.transport === 'sse' ? 'sse' : 'http';
    out[urlKey] = item.url;
    if (item.headers && Object.keys(item.headers).length > 0) {
      out.headers = item.headers;
    }
    return out;
  }

  const out: Record<string, unknown> = {};
  if (typeField) out.type = 'stdio';
  out.command = item.command ?? '';
  if (item.args && item.args.length > 0) {
    out.args = item.args;
  }
  if (item.env && Object.keys(item.env).length > 0) {
    out.env = item.env;
  }
  return out;
}

function readStandardEntry(
  id: string,
  obj: Record<string, unknown>,
  ctx: DialectContext
): RawDiscoveredMcp | null {
  const { urlKey } = ctx.descriptor.mcp;
  const urlCandidates = [obj[urlKey], obj.url, obj.serverUrl, obj.httpUrl];
  const url = urlCandidates.find((v): v is string => typeof v === 'string');
  let command: string | undefined;
  let args = asStringArray(obj.args);
  if (typeof obj.command === 'string') {
    command = obj.command;
  } else {
    const cmdArr = asStringArray(obj.command);
    if (cmdArr && cmdArr.length > 0) {
      command = cmdArr[0];
      args = [...cmdArr.slice(1), ...(args ?? [])];
    }
  }
  if (!url && !command) return null;

  const headers = sanitizeRecordForStorage(asStringRecord(obj.headers));
  const env = sanitizeRecordForStorage(asStringRecord(obj.env));
  const transport = url
    ? obj.type === 'sse' || obj.transport === 'sse'
      ? 'sse'
      : 'http'
    : 'stdio';
  return {
    id,
    harness: ctx.harnessId,
    transport,
    command,
    args,
    url,
    headers,
    env,
    authType: inferAuthType(undefined, headers),
    enabled: obj.disabled !== true && obj.enabled !== false,
  };
}

export const standardDialect: McpDialectImpl = {
  buildEntry: buildStandardEntry,
  buildGatewayEntry: (url, ctx) => {
    const out: Record<string, unknown> = {};
    if (ctx.descriptor.mcp.typeField) out.type = 'http';
    out[ctx.descriptor.mcp.urlKey] = url;
    return out;
  },
  readEntry: readStandardEntry,
  ownedKeys: (ctx) =>
    Array.from(
      new Set([
        'type',
        'transport',
        ctx.descriptor.mcp.urlKey,
        'url',
        'serverUrl',
        'httpUrl',
        'command',
        'args',
        'env',
        'headers',
        'disabled',
        'enabled',
      ])
    ),
};
