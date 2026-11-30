import { sanitizeRecordForStorage } from '../secrets.js';
import {
  asStringArray,
  asStringRecord,
  inferAuthType,
  type DialectContext,
  type McpDialectImpl,
  type RawDiscoveredMcp,
} from './dialect.js';
import { resolveEffectiveMcp, resolveToolFilter } from './mcp-config-helper.js';
import type { DesiredMcpEntry } from './types.js';

function buildHermesEntry(entry: DesiredMcpEntry, ctx: DialectContext): Record<string, unknown> {
  const item = resolveEffectiveMcp(entry.item, ctx.harnessId);
  const { allocation } = entry;
  const out: Record<string, unknown> = {};

  if (item.url) {
    out.url = item.url;
    if (item.timeoutSec !== undefined) out.timeout = item.timeoutSec;
    if (item.authType === 'oauth') out.auth = 'oauth';
    if (item.headers && Object.keys(item.headers).length > 0) {
      out.headers = item.headers;
    }
  } else if (item.command) {
    out.command = item.command;
    if (item.args && item.args.length > 0) out.args = item.args;
    if (item.env && Object.keys(item.env).length > 0) out.env = item.env;
  }

  out.enabled = true;

  const { enabledTools, disabledTools } = resolveToolFilter(item, allocation, ctx.harnessId);
  if ((enabledTools && enabledTools.length > 0) || (disabledTools && disabledTools.length > 0)) {
    const tools: Record<string, unknown> = {};
    if (enabledTools && enabledTools.length > 0) tools.include = enabledTools;
    if (disabledTools && disabledTools.length > 0) tools.exclude = disabledTools;
    out.tools = tools;
  }

  return out;
}

function readHermesEntry(
  id: string,
  obj: Record<string, unknown>,
  ctx: DialectContext
): RawDiscoveredMcp | null {
  const url = typeof obj.url === 'string' ? obj.url : undefined;
  const command = typeof obj.command === 'string' ? obj.command : undefined;
  if (!url && !command) return null;

  const headers = sanitizeRecordForStorage(asStringRecord(obj.headers));
  const env = sanitizeRecordForStorage(asStringRecord(obj.env));
  const toolsObj =
    obj.tools && typeof obj.tools === 'object' ? (obj.tools as Record<string, unknown>) : undefined;
  const transport = url ? (obj.transport === 'sse' ? 'sse' : 'http') : 'stdio';

  return {
    id,
    harness: ctx.harnessId,
    transport,
    command,
    args: asStringArray(obj.args),
    url,
    headers,
    env,
    timeoutSec: typeof obj.timeout === 'number' ? obj.timeout : undefined,
    authType: inferAuthType(obj.auth, headers),
    enabled: obj.enabled !== false,
    enabledTools: toolsObj ? asStringArray(toolsObj.include) : undefined,
    disabledTools: toolsObj ? asStringArray(toolsObj.exclude) : undefined,
  };
}

/** Hermes `config.yaml` `mcp_servers` dialect (OAuth auth, timeout, tools include/exclude). */
export const hermesDialect: McpDialectImpl = {
  buildEntry: buildHermesEntry,
  buildGatewayEntry: (url) => ({ url, enabled: true }),
  readEntry: readHermesEntry,
  // Keep fields Hermes understands but HarnessHub does not model (e.g. `connect_timeout`).
  ownedKeys: () => ['url', 'timeout', 'auth', 'headers', 'transport', 'command', 'args', 'env', 'enabled', 'tools'],
};
