import type { HarnessDescriptor } from '../harnesses/descriptor.js';
import type { McpTransport } from '../types.js';
import type { DesiredMcpEntry } from './types.js';

/** A single MCP server entry as read back from a harness config, before cross-harness merge. */
export interface RawDiscoveredMcp {
  id: string;
  harness: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  headers?: Record<string, string>;
  env?: Record<string, string>;
  envVars?: string[];
  timeoutSec?: number;
  authType: 'none' | 'oauth' | 'bearer' | 'header';
  enabled: boolean;
  enabledTools?: string[];
  disabledTools?: string[];
}

export interface DialectContext {
  harnessId: string;
  descriptor: HarnessDescriptor;
}

/**
 * How one family of harnesses spells an MCP server entry. Translates between HarnessHub's
 * canonical McpServerItem and the on-disk entry, in both directions.
 */
export interface McpDialectImpl {
  /** Keys under the servers object that are not servers (e.g. OpenCode's legacy `servers`). */
  ignoreKeys?: string[];
  buildEntry(entry: DesiredMcpEntry, ctx: DialectContext): Record<string, unknown>;
  buildGatewayEntry(url: string, ctx: DialectContext): Record<string, unknown>;
  /** Flatten the servers object into [id, entry] pairs (handles nested legacy layouts). */
  listEntries?(servers: Record<string, unknown>): Array<[string, Record<string, unknown>]>;
  readEntry(id: string, entry: Record<string, unknown>, ctx: DialectContext): RawDiscoveredMcp | null;
  /**
   * Keys this dialect fully owns. When set, unknown keys already present on disk are preserved
   * on update and ignored for change detection (so harness-added fields are never clobbered).
   */
  ownedKeys?(ctx: DialectContext): string[];
}

export function asStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) return undefined;
  return val.filter((v): v is string => typeof v === 'string');
}

export function asStringRecord(val: unknown): Record<string, string> | undefined {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val)) {
    if (typeof v === 'string') out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function inferAuthType(
  rawAuth: unknown,
  headers?: Record<string, string>
): 'none' | 'oauth' | 'bearer' | 'header' {
  if (rawAuth === 'oauth') return 'oauth';
  if (headers) {
    const keys = Object.keys(headers).map((k) => k.toLowerCase());
    if (keys.some((k) => k === 'authorization')) return 'bearer';
    if (keys.length > 0) return 'header';
  }
  return 'none';
}
