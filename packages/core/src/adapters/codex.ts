import {
  extractExactEnvVarName,
  normalizeSecretReference,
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
import { resolveEffectiveMcp, resolveToolFilter } from './mcp-config-helper.js';
import type { DesiredMcpEntry } from './types.js';

function buildCodexEntry(entry: DesiredMcpEntry, ctx: DialectContext): Record<string, unknown> {
  const item = resolveEffectiveMcp(entry.item, ctx.harnessId);
  const { allocation } = entry;
  const out: Record<string, unknown> = {};

  if (item.url) {
    out.url = item.url;
    if (item.headers && Object.keys(item.headers).length > 0) {
      const staticHeaders: Record<string, string> = {};
      const envHttpHeaders: Record<string, string> = {};
      for (const [headerName, rawVal] of Object.entries(item.headers)) {
        const normalized = normalizeSecretReference(rawVal.trim());
        if (headerName.toLowerCase() === 'authorization') {
          const bearerMatch = /^Bearer\s+\$\{([A-Z0-9_]+)\}$/i.exec(normalized);
          if (bearerMatch?.[1]) {
            out.bearer_token_env_var = bearerMatch[1];
            continue;
          }
        }
        const exactEnvVar = extractExactEnvVarName(normalized);
        if (exactEnvVar) {
          envHttpHeaders[headerName] = exactEnvVar;
          continue;
        }
        staticHeaders[headerName] = rawVal;
      }
      if (Object.keys(staticHeaders).length > 0) {
        out.http_headers = staticHeaders;
      }
      if (Object.keys(envHttpHeaders).length > 0) {
        out.env_http_headers = envHttpHeaders;
      }
    }
  } else if (item.command) {
    out.command = item.command;
    if (item.args && item.args.length > 0) {
      out.args = item.args;
    }
    if (item.env && Object.keys(item.env).length > 0) {
      out.env = item.env;
    }
    if (item.envVars && item.envVars.length > 0) {
      out.env_vars = item.envVars;
    }
  }

  if (item.timeoutSec !== undefined) {
    out.tool_timeout_sec = item.timeoutSec;
  }

  const { enabledTools, disabledTools } = resolveToolFilter(item, allocation, ctx.harnessId);
  if (enabledTools && enabledTools.length > 0) {
    out.enabled_tools = enabledTools;
  }
  if (disabledTools && disabledTools.length > 0) {
    out.disabled_tools = disabledTools;
  }

  return out;
}

function readCodexEntry(
  id: string,
  obj: Record<string, unknown>,
  ctx: DialectContext
): RawDiscoveredMcp | null {
  const url = typeof obj.url === 'string' ? obj.url : undefined;
  const command = typeof obj.command === 'string' ? obj.command : undefined;
  if (!url && !command) return null;

  const rawHeaders: Record<string, string> = {
    ...(asStringRecord(obj.http_headers) ?? {}),
  };
  const envHttpHeaders = asStringRecord(obj.env_http_headers);
  if (envHttpHeaders) {
    for (const [headerName, envVarName] of Object.entries(envHttpHeaders)) {
      rawHeaders[headerName] = `\${${envVarName}}`;
    }
  }
  if (typeof obj.bearer_token_env_var === 'string' && obj.bearer_token_env_var.trim()) {
    rawHeaders.Authorization = `Bearer \${${obj.bearer_token_env_var.trim()}}`;
  }

  const headers = sanitizeRecordForStorage(
    Object.keys(rawHeaders).length > 0 ? rawHeaders : undefined
  );
  const env = sanitizeRecordForStorage(asStringRecord(obj.env));
  return {
    id,
    harness: ctx.harnessId,
    transport: url ? 'http' : 'stdio',
    command,
    args: asStringArray(obj.args),
    url,
    headers,
    env,
    envVars: asStringArray(obj.env_vars),
    timeoutSec: typeof obj.tool_timeout_sec === 'number' ? obj.tool_timeout_sec : undefined,
    authType: inferAuthType(undefined, headers),
    enabled: obj.enabled !== false,
    enabledTools: asStringArray(obj.enabled_tools),
    disabledTools: asStringArray(obj.disabled_tools),
  };
}

/** Codex `config.toml` `[mcp_servers.*]` dialect (env_http_headers, bearer_token_env_var, tool filters). */
export const codexDialect: McpDialectImpl = {
  buildEntry: buildCodexEntry,
  buildGatewayEntry: (url) => ({ url }),
  readEntry: readCodexEntry,
  // Keep fields such as `startup_timeout_sec` that HarnessHub does not model.
  ownedKeys: () => [
    'url',
    'http_headers',
    'env_http_headers',
    'bearer_token_env_var',
    'command',
    'args',
    'env',
    'env_vars',
    'tool_timeout_sec',
    'enabled',
    'enabled_tools',
    'disabled_tools',
  ],
};
