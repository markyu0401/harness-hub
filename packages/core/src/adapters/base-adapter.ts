import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { HarnessDescriptor, ResolvedHarness } from '../harnesses/descriptor.js';
import { expandHome } from '../harnesses/loader.js';
import type { ApplyResult, SyncAction, SyncPlan, VerificationResult } from '../types.js';
import { verifyHarnessStatic } from '../verifier/verify.js';
import { parseMcpConfig } from './config-format.js';
import type { DialectContext, McpDialectImpl, RawDiscoveredMcp } from './dialect.js';
import { getDialect } from './dialects.js';
import {
  createBackupSnapshot,
  getManifestPath,
  readManifest,
  writeManifest,
} from './manifest.js';
import { computeMcpConfigActions, deepEqualMcpEntry } from './mcp-config-helper.js';
import { applySkillSymlinks, planSkillSymlinks, type SymlinkOperation } from './symlink-sync.js';
import type {
  HarnessAdapter,
  HarnessCurrentState,
  HarnessDesiredState,
  HarnessDetectionResult,
} from './types.js';

export interface ConfigPlanOutput {
  changed: boolean;
  actions: SyncAction[];
  beforeText: string;
  afterText: string;
  nextManagedMcpKeys: string[];
  warnings?: string[];
}

export interface ExtendedSyncPlan extends SyncPlan {
  _internal?: {
    symlinkOps: SymlinkOperation[];
    nextManagedSkills: string[];
    nextManagedMcpKeys: string[];
    configChanged: boolean;
    nextConfigText: string;
    /** Inputs needed to re-plan the config against a newer on-disk file at apply time. */
    desired: HarnessDesiredState;
    managedMcpKeys: string[];
    configBeforeText: string;
  };
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

function isEmptyContainer(val: unknown): boolean {
  return (Array.isArray(val) && val.length === 0) || (isPlainObject(val) && Object.keys(val).length === 0);
}

function withoutEmptyContainers(val: unknown): unknown {
  if (!isPlainObject(val)) return val;
  return Object.fromEntries(Object.entries(val).filter(([, v]) => !isEmptyContainer(v)));
}

/**
 * Generic harness adapter driven entirely by a HarnessDescriptor: symlinked skills directory,
 * MCP servers at `descriptor.mcp.keyPath` inside a json/toml/yaml file, entries spelled in the
 * descriptor's dialect. Every write is derived from an inspectable SyncPlan and backed up first.
 */
export class DescriptorHarnessAdapter implements HarnessAdapter {
  readonly id: string;
  readonly displayName: string;
  readonly skillsDir: string;
  readonly configPath: string;
  readonly descriptor: HarnessDescriptor;
  private readonly dialect: McpDialectImpl;
  private readonly ctx: DialectContext;

  constructor(
    resolved: ResolvedHarness,
    private readonly homeDir: string
  ) {
    this.descriptor = resolved.descriptor;
    this.id = resolved.descriptor.id;
    this.displayName = resolved.descriptor.displayName;
    this.skillsDir = resolved.skillsDir;
    this.configPath = resolved.configPath;
    this.dialect = getDialect(resolved.descriptor.mcp.dialect);
    this.ctx = { harnessId: this.id, descriptor: resolved.descriptor };
  }

  async detect(): Promise<HarnessDetectionResult> {
    const [skillsDirExists, configExists, markerExists, binFound] = await Promise.all([
      pathExists(this.skillsDir),
      pathExists(this.configPath),
      anyPathExists(this.descriptor.detect.paths.map((p) => expandHome(p, this.homeDir))),
      anyBinOnPath(this.descriptor.detect.bins),
    ]);
    return {
      harnessId: this.id,
      displayName: this.displayName,
      installed: skillsDirExists || configExists || markerExists || binFound,
      skillsDir: this.skillsDir,
      skillsDirExists,
      configPath: this.configPath,
      configExists,
    };
  }

  /** Server ids configured on disk, in this harness's dialect. */
  parseConfiguredMcpKeys(configText: string): string[] {
    try {
      const doc = parseMcpConfig(this.descriptor.mcp.format, this.descriptor.mcp.keyPath, configText);
      const ignore = new Set(this.dialect.ignoreKeys ?? []);
      return Object.keys(doc.servers())
        .filter((k) => !ignore.has(k))
        .sort();
    } catch {
      return [];
    }
  }

  async readCurrentState(): Promise<HarnessCurrentState> {
    const manifest = await readManifest(this.skillsDir);
    let installedSkillNames: string[] = [];
    try {
      const entries = await fs.readdir(this.skillsDir, { withFileTypes: true });
      installedSkillNames = entries
        .filter((e) => !e.name.startsWith('.'))
        .map((e) => e.name)
        .sort();
    } catch {
      installedSkillNames = [];
    }

    let configuredMcpKeys: string[] = [];
    try {
      const text = await fs.readFile(this.configPath, 'utf8');
      configuredMcpKeys = this.parseConfiguredMcpKeys(text);
    } catch {
      configuredMcpKeys = [];
    }

    return {
      harnessId: this.id,
      installedSkillNames,
      managedSkillNames: manifest.managedSkills,
      configuredMcpKeys,
      managedMcpKeys: manifest.managedMcpKeys,
    };
  }

  planConfigUpdate(
    currentConfigText: string | undefined,
    desired: HarnessDesiredState,
    managedMcpKeys: string[],
    availableEnvVars?: Set<string>
  ): ConfigPlanOutput {
    const beforeText = currentConfigText ?? '';
    const { format, keyPath } = this.descriptor.mcp;
    const doc = parseMcpConfig(format, keyPath, beforeText);
    const existing = doc.servers();
    const ignore = new Set(this.dialect.ignoreKeys ?? []);
    const currentKeys = Object.keys(existing).filter((k) => !ignore.has(k));

    // Dialects that declare owned keys keep any harness-added fields on disk untouched.
    const owned = this.dialect.ownedKeys ? new Set(this.dialect.ownedKeys(this.ctx)) : undefined;
    const keepUnknown = (id: string, built: Record<string, unknown>): Record<string, unknown> => {
      if (!owned) return built;
      const prev = existing[id];
      if (!isPlainObject(prev)) return built;
      const extra = Object.fromEntries(Object.entries(prev).filter(([k]) => !owned.has(k)));
      return { ...built, ...extra };
    };

    const comp = computeMcpConfigActions<Record<string, unknown>>({
      configPath: this.configPath,
      currentKeys,
      desired,
      managedMcpKeys,
      buildEntry: (e) => keepUnknown(e.id, this.dialect.buildEntry(e, this.ctx)),
      buildGatewayEntry: (gw) => keepUnknown(gw.id, this.dialect.buildGatewayEntry(gw.url, this.ctx)),
      explicitlyDisabledIds: desired.disabledMcpIds,
      existingEntries: existing,
      availableEnvVars,
      traits: {
        dialect: this.descriptor.mcp.dialect,
        headerEnvExpansion: this.descriptor.mcp.headerEnvExpansion,
        displayName: this.displayName,
      },
      isSameEntry: (key, nextEntry) =>
        owned
          ? deepEqualMcpEntry(withoutEmptyContainers(existing[key]), withoutEmptyContainers(nextEntry))
          : deepEqualMcpEntry(existing[key], nextEntry),
    });

    if (comp.actions.length === 0) {
      return {
        changed: false,
        actions: [],
        beforeText,
        afterText: beforeText,
        nextManagedMcpKeys: comp.nextManagedMcpKeys,
        warnings: comp.warnings,
      };
    }

    // For dialects that tolerate harness-added fields, rewrite only entries that actually changed so
    // unrelated entries keep their exact on-disk spelling (e.g. Claude's `"args": []`).
    const upserts = owned
      ? new Map(
          Array.from(comp.desiredEntries).filter(
            ([id, entry]) =>
              !currentKeys.includes(id) ||
              !deepEqualMcpEntry(withoutEmptyContainers(existing[id]), withoutEmptyContainers(entry))
          )
        )
      : comp.desiredEntries;

    return {
      changed: true,
      actions: comp.actions,
      beforeText,
      afterText: doc.render(upserts, comp.removeKeys),
      nextManagedMcpKeys: comp.nextManagedMcpKeys,
      warnings: comp.warnings,
    };
  }

  async planSync(desired: HarnessDesiredState): Promise<ExtendedSyncPlan> {
    const manifest = await readManifest(this.skillsDir);
    const heldSkillIds = new Set(
      (desired.heldKeys ?? []).filter((k) => k.startsWith('skill:')).map((k) => k.slice(6))
    );
    const symlinkPlan = await planSkillSymlinks(this.skillsDir, desired.skills, manifest, heldSkillIds);

    const currentConfigText = await readIfExists(this.configPath);
    const availableEnvVars = await this.collectAvailableEnvVars();
    const configPlan = this.planConfigUpdate(
      currentConfigText,
      desired,
      manifest.managedMcpKeys,
      availableEnvVars
    );
    const actions: SyncAction[] = [
      ...symlinkPlan.operations.map((o) => o.action),
      ...configPlan.actions,
    ];

    const hasActionableChanges = actions.some((a) => a.kind !== 'symlink_skip_unmanaged');

    return {
      harnessId: this.id,
      displayName: this.displayName,
      actions,
      configPreviewBefore: configPlan.changed ? configPlan.beforeText : undefined,
      configPreviewAfter: configPlan.changed ? configPlan.afterText : undefined,
      warnings: [...symlinkPlan.warnings, ...(configPlan.warnings ?? [])],
      hasChanges: hasActionableChanges || configPlan.changed,
      _internal: {
        symlinkOps: symlinkPlan.operations,
        nextManagedSkills: symlinkPlan.nextManagedSkills,
        nextManagedMcpKeys: configPlan.nextManagedMcpKeys,
        configChanged: configPlan.changed,
        nextConfigText: configPlan.afterText,
        desired,
        managedMcpKeys: manifest.managedMcpKeys,
        configBeforeText: configPlan.beforeText,
      },
    };
  }

  async applySync(plan: ExtendedSyncPlan, backupDir: string): Promise<ApplyResult> {
    const internal = plan._internal;
    if (!internal) {
      return {
        harnessId: this.id,
        appliedCount: 0,
        skippedCount: 0,
        errors: ['Invalid SyncPlan: missing internal execution state (generate plan with planSync first).'],
      };
    }

    if (!plan.hasChanges) {
      return {
        harnessId: this.id,
        appliedCount: 0,
        skippedCount: internal.symlinkOps.filter((o) => o.action.kind === 'symlink_skip_unmanaged')
          .length,
        errors: [],
      };
    }

    const manifestPath = getManifestPath(this.skillsDir);
    const snapshot = await createBackupSnapshot({
      backupsDir: backupDir,
      reason: `Apply sync to ${this.displayName}`,
      harnesses: [this.id],
      filePaths: [this.configPath, manifestPath],
    });

    const errors: string[] = [];
    let appliedCount = 0;

    const symlinkResult = await applySkillSymlinks(internal.symlinkOps);
    appliedCount += symlinkResult.applied;
    errors.push(...symlinkResult.errors);

    let nextManagedMcpKeys = internal.nextManagedMcpKeys;
    if (internal.configChanged) {
      try {
        // Harnesses such as Claude Code rewrite their own config while running. If the file moved
        // since the plan was made, re-apply the same desired state on top of the fresh contents
        // instead of overwriting the harness's newer writes with a stale snapshot.
        let nextText = internal.nextConfigText;
        const freshText = (await readIfExists(this.configPath)) ?? '';
        if (freshText !== internal.configBeforeText) {
          const replanned = this.planConfigUpdate(
            freshText,
            internal.desired,
            internal.managedMcpKeys,
            await this.collectAvailableEnvVars()
          );
          nextText = replanned.afterText;
          nextManagedMcpKeys = replanned.nextManagedMcpKeys;
        }
        if (nextText !== freshText) {
          await fs.mkdir(path.dirname(this.configPath), { recursive: true });
          const tmpPath = `${this.configPath}.tmp-${process.pid}-${Date.now()}`;
          await fs.writeFile(tmpPath, nextText, 'utf8');
          await fs.rename(tmpPath, this.configPath);
          appliedCount++;
        }
      } catch (err) {
        errors.push(
          `Failed writing config ${this.configPath}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    await writeManifest(this.skillsDir, {
      version: 1,
      managedSkills: internal.nextManagedSkills,
      managedMcpKeys: nextManagedMcpKeys,
      updatedAt: new Date().toISOString(),
    });

    return {
      harnessId: this.id,
      appliedCount,
      skippedCount: symlinkResult.skipped,
      backupId: snapshot.id,
      errors,
    };
  }

  async verifyLive(): Promise<VerificationResult> {
    return verifyHarnessStatic(this.id, this.displayName, this.skillsDir, this.configPath, undefined, {
      format: this.descriptor.mcp.format,
      liveProbe: this.descriptor.liveProbe,
    });
  }

  intentFingerprints(desired: HarnessDesiredState): Record<string, string> {
    const out: Record<string, string> = {};
    for (const s of desired.skills) out[`skill:${s.id}`] = fingerprint({ link: s.canonicalPath });
    for (const e of desired.mcps) out[`mcp:${e.id}`] = fingerprint(this.dialect.buildEntry(e, this.ctx));
    if (desired.gatewayEntry) {
      out[`mcp:${desired.gatewayEntry.id}`] = fingerprint(
        this.dialect.buildGatewayEntry(desired.gatewayEntry.url, this.ctx)
      );
    }
    return out;
  }

  async diskFingerprints(keys: string[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    let servers: Record<string, unknown> | undefined;
    for (const key of keys) {
      if (key.startsWith('skill:')) {
        const linkPath = path.join(this.skillsDir, key.slice(6));
        try {
          const st = await fs.lstat(linkPath);
          out[key] = st.isSymbolicLink()
            ? fingerprint({ link: await fs.realpath(linkPath).catch(() => fs.readlink(linkPath)) })
            : 'unmanaged';
        } catch {
          out[key] = 'absent';
        }
      } else if (key.startsWith('mcp:')) {
        servers ??= await this.readDiskServers();
        const entry = servers[key.slice(4)];
        out[key] = entry === undefined ? 'absent' : fingerprint(entry);
      }
    }
    return out;
  }

  async readDiskMcp(id: string): Promise<RawDiscoveredMcp | undefined> {
    const entry = (await this.readDiskServers())[id];
    if (!isPlainObject(entry)) return undefined;
    return this.dialect.readEntry(id, entry, this.ctx) ?? undefined;
  }

  private async readDiskServers(): Promise<Record<string, unknown>> {
    try {
      const text = await readIfExists(this.configPath);
      return parseMcpConfig(this.descriptor.mcp.format, this.descriptor.mcp.keyPath, text).servers();
    } catch {
      return {};
    }
  }

  private async collectAvailableEnvVars(): Promise<Set<string>> {
    const keys = new Set<string>();
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined) keys.add(k);
    }
    if (this.descriptor.envFile) {
      const envRaw = await readIfExists(expandHome(this.descriptor.envFile, this.homeDir));
      for (const line of (envRaw ?? '').split('\n')) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eq = trimmed.indexOf('=');
        if (eq > 0) {
          const varName = trimmed.slice(0, eq).replace(/^export\s+/, '').trim();
          if (varName) keys.add(varName);
        }
      }
    }
    return keys;
  }
}

/** Order-independent content hash (object keys sorted) so equal entries always match. */
function fingerprint(value: unknown): string {
  const canon = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(canon)
      : isPlainObject(v)
        ? Object.fromEntries(
            Object.keys(v)
              .filter((k) => v[k] !== undefined)
              .sort()
              .map((k) => [k, canon(v[k])])
          )
        : v;
  return crypto.createHash('sha256').update(JSON.stringify(canon(value))).digest('hex').slice(0, 16);
}

async function readIfExists(p: string): Promise<string | undefined> {
  try {
    return await fs.readFile(p, 'utf8');
  } catch {
    return undefined;
  }
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function anyPathExists(paths: string[]): Promise<boolean> {
  const results = await Promise.all(paths.map(pathExists));
  return results.some(Boolean);
}

async function anyBinOnPath(bins: string[]): Promise<boolean> {
  if (bins.length === 0) return false;
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const bin of bins) {
    for (const dir of dirs) {
      if (await pathExists(path.join(dir, bin))) return true;
    }
  }
  return false;
}
