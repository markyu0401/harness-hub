import {
  formatRecordForOpenCode,
  hasSecretBackedAuth,
  sanitizeRecordForStorage,
} from '../secrets.js';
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

function buildOpenCodeEntry(entry: DesiredMcpEntry, ctx: DialectContext): Record<string, unknown> {
  const item = resolveEffectiveMcp(entry.item, ctx.harnessId);
  if (item.url) {
    const out: Record<string, unknown> = {
      type: 'remote',
      url: item.url,
      enabled: true,
    };
    if (item.headers && Object.keys(item.headers).length > 0) {
      out.headers = formatRecordForOpenCode(item.headers);
      if (hasSecretBackedAuth(item)) {
        out.oauth = false;
      }
    }
    return out;
  }

  const out: Record<string, unknown> = {
    type: 'local',
    command: [item.command ?? '', ...(item.args ?? [])].filter(Boolean),
    enabled: true,
  };
  if (item.env && Object.keys(item.env).length > 0) {
    out.environment = formatRecordForOpenCode(item.env);
  }
  return out;
}

function readOpenCodeEntry(
  id: string,
  entry: Record<string, unknown>,
  ctx: DialectContext
): RawDiscoveredMcp | null {
  const url = typeof entry.url === 'string' ? entry.url : undefined;
  const cmdArr = asStringArray(entry.command);
  const command = cmdArr?.[0];
  const args = cmdArr ? cmdArr.slice(1) : undefined;
  if (!url && !command) return null;

  const headers = sanitizeRecordForStorage(asStringRecord(entry.headers));
  const env = sanitizeRecordForStorage(asStringRecord(entry.environment));
  const transport = entry.type === 'remote' || url ? 'http' : 'stdio';

  return {
    id,
    harness: ctx.harnessId,
    transport,
    command,
    args: args && args.length > 0 ? args : undefined,
    url,
    headers,
    env,
    authType: inferAuthType(undefined, headers),
    enabled: entry.enabled !== false,
  };
}

/** OpenCode `opencode.json` `mcp` dialect (type local/remote, command array, `environment`). */
export const opencodeDialect: McpDialectImpl = {
  ignoreKeys: ['servers'],
  buildEntry: buildOpenCodeEntry,
  buildGatewayEntry: (url) => ({ type: 'remote', url, enabled: true }),
  listEntries(servers) {
    const out: Array<[string, Record<string, unknown>]> = [];
    for (const [key, val] of Object.entries(servers)) {
      if (!val || typeof val !== 'object') continue;
      const obj = val as Record<string, unknown>;
      // Handle occasional nested `mcp.servers.<name>` layout while supporting standard `mcp.<name>`
      if (key === 'servers' && !obj.type && !obj.url && !obj.command) {
        for (const [nestedId, nestedVal] of Object.entries(obj)) {
          if (nestedVal && typeof nestedVal === 'object') {
            out.push([nestedId, nestedVal as Record<string, unknown>]);
          }
        }
        continue;
      }
      out.push([key, obj]);
    }
    return out;
  },
  readEntry: readOpenCodeEntry,
  // Keep fields such as `timeout` that HarnessHub does not model.
  ownedKeys: () => ['type', 'url', 'enabled', 'headers', 'oauth', 'command', 'environment'],
};
