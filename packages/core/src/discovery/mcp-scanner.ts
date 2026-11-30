import fs from 'node:fs/promises';
import { parseMcpConfig } from '../adapters/config-format.js';
import type { RawDiscoveredMcp } from '../adapters/dialect.js';
import { getDialect } from '../adapters/dialects.js';
import { deepEqualMcpEntry } from '../adapters/mcp-config-helper.js';
import type { ResolvedHarness } from '../harnesses/descriptor.js';
import type { HarnessId, HostPaths, McpHarnessAllocation, McpServerItem } from '../types.js';

const IGNORED_BUILTIN_MCPS = new Set(['node_repl', 'harness-skills', 'harness-hub']);

async function readIfExists(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return undefined;
  }
}

/** Read every MCP server configured for one harness, using its descriptor's format + dialect. */
export async function scanHarnessMcps(harness: ResolvedHarness): Promise<RawDiscoveredMcp[]> {
  const raw = await readIfExists(harness.configPath);
  if (!raw) return [];
  const { descriptor } = harness;
  const dialect = getDialect(descriptor.mcp.dialect);
  const ctx = { harnessId: descriptor.id, descriptor };
  try {
    const servers = parseMcpConfig(descriptor.mcp.format, descriptor.mcp.keyPath, raw).servers();
    const entries =
      dialect.listEntries?.(servers) ??
      Object.entries(servers).filter(
        (pair): pair is [string, Record<string, unknown>] =>
          Boolean(pair[1]) && typeof pair[1] === 'object' && !Array.isArray(pair[1])
      );
    const result: RawDiscoveredMcp[] = [];
    for (const [id, entry] of entries) {
      if (IGNORED_BUILTIN_MCPS.has(id)) continue;
      const item = dialect.readEntry(id, entry, ctx);
      if (item) result.push(item);
    }
    return result;
  } catch {
    return [];
  }
}

export interface McpScanReport {
  mcps: McpServerItem[];
  allocations: Record<string, Partial<Record<HarnessId, McpHarnessAllocation>>>;
}

/**
 * Scan every known harness for configured MCP servers and merge them into a unified catalog.
 */
export async function scanMcps(paths: HostPaths): Promise<McpScanReport> {
  // Legacy merge order (codex, opencode, hermes, antigravity) decides the "primary" entry; keep it.
  const mergeOrder = ['codex', 'opencode', 'hermes', 'antigravity'];
  const ordered = [...paths.harnessList].sort((a, b) => {
    const ia = mergeOrder.indexOf(a.descriptor.id);
    const ib = mergeOrder.indexOf(b.descriptor.id);
    return (ia === -1 ? mergeOrder.length : ia) - (ib === -1 ? mergeOrder.length : ib);
  });
  const discovered = (await Promise.all(ordered.map(scanHarnessMcps))).flat();

  const byId = new Map<string, RawDiscoveredMcp[]>();
  for (const item of discovered) {
    const list = byId.get(item.id) ?? [];
    list.push(item);
    byId.set(item.id, list);
  }

  const mcps: McpServerItem[] = [];
  const allocations: Record<string, Partial<Record<HarnessId, McpHarnessAllocation>>> = {};

  for (const [id, entries] of Array.from(byId.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const primary = entries[0]!;
    const mergedHeaders = Object.assign({}, ...entries.map((e) => e.headers ?? {}));
    const mergedEnv = Object.assign({}, ...entries.map((e) => e.env ?? {}));
    const mergedEnvVars = Array.from(new Set(entries.flatMap((e) => e.envVars ?? [])));

    const enabledSource = entries.find((e) => e.enabledTools?.length);
    const disabledSource = entries.find((e) => e.disabledTools?.length);
    const firstEnabledTools = enabledSource?.enabledTools;
    const firstDisabledTools = disabledSource?.disabledTools;

    // Preserve per-harness overrides when the same server id uses a different transport/command/url
    const harnessOverrides: Record<
      string,
      {
        transport?: 'stdio' | 'http' | 'sse';
        command?: string;
        args?: string[];
        url?: string;
        headers?: Record<string, string>;
        env?: Record<string, string>;
      }
    > = {};
    // If harnesses disagree on how to reach the server (stdio vs url), pin every harness — including
    // the primary — to its own transport. Otherwise the merged item carries both a command and a
    // url, and harnesses without an override would be silently switched to the other transport.
    const transportsDisagree = entries.some(
      (e) => e.transport !== primary.transport || e.url !== primary.url || e.command !== primary.command
    );
    for (const entry of entries) {
      if (transportsDisagree) {
        harnessOverrides[entry.harness] = {
          transport: entry.transport,
          command: entry.command,
          args: entry.args,
          url: entry.url,
          headers: entry.headers,
          env: entry.env,
        };
      }
    }

    // Harnesses often run the same server with per-harness env/args/headers (e.g. an env var naming
    // the calling harness). When they disagree, pin each harness to its own on-disk values so a
    // sync never rewrites one harness's entry with another harness's settings.
    const pinPerHarness = <K extends 'env' | 'args' | 'headers'>(
      key: K,
      applies: (e: RawDiscoveredMcp) => boolean
    ) => {
      const relevant = entries.filter(applies);
      const first = relevant[0];
      if (!first || relevant.every((e) => deepEqualMcpEntry(e[key] ?? null, first[key] ?? null))) return;
      for (const e of relevant) {
        const empty = (key === 'args' ? [] : {}) as NonNullable<RawDiscoveredMcp[K]>;
        harnessOverrides[e.harness] = { ...harnessOverrides[e.harness], [key]: e[key] ?? empty };
      }
    };
    pinPerHarness('env', (e) => Boolean(e.command));
    pinPerHarness('args', (e) => Boolean(e.command));
    pinPerHarness('headers', (e) => Boolean(e.url));

    mcps.push({
      id,
      name: id,
      transport: primary.transport,
      command: primary.command ?? entries.find((e) => e.command)?.command,
      args: primary.args ?? entries.find((e) => e.args)?.args,
      url: primary.url ?? entries.find((e) => e.url)?.url,
      headers: Object.keys(mergedHeaders).length > 0 ? mergedHeaders : undefined,
      env: Object.keys(mergedEnv).length > 0 ? mergedEnv : undefined,
      envVars: mergedEnvVars.length > 0 ? mergedEnvVars : undefined,
      timeoutSec: entries.find((e) => e.timeoutSec !== undefined)?.timeoutSec,
      authType: entries.find((e) => e.authType !== 'none')?.authType ?? 'none',
      discoveredIn: Array.from(new Set(entries.map((e) => e.harness))),
      defaultEnabledTools: firstEnabledTools,
      defaultDisabledTools: firstDisabledTools,
      defaultEnabledToolsFrom: enabledSource?.harness,
      defaultDisabledToolsFrom: disabledSource?.harness,
      harnessOverrides: Object.keys(harnessOverrides).length > 0 ? harnessOverrides : undefined,
    });

    const perHarness: Partial<Record<HarnessId, McpHarnessAllocation>> = {};
    for (const entry of entries) {
      perHarness[entry.harness] = {
        enabled: entry.enabled,
        mode: 'direct',
        enabledTools: entry.enabledTools,
        disabledTools: entry.disabledTools,
      };
    }
    allocations[id] = perHarness;
  }

  return { mcps, allocations };
}
