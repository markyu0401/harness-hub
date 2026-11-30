import path from 'node:path';
import type { RawDiscoveredMcp } from './dialect.js';
import type {
  ApplyResult,
  HarnessId,
  McpHarnessAllocation,
  McpServerItem,
  RegistryFile,
  SyncPlan,
  VerificationResult,
} from '../types.js';

export interface HarnessDetectionResult {
  harnessId: HarnessId;
  displayName: string;
  installed: boolean;
  skillsDir: string;
  skillsDirExists: boolean;
  configPath: string;
  configExists: boolean;
}

export interface HarnessCurrentState {
  harnessId: HarnessId;
  installedSkillNames: string[];
  managedSkillNames: string[];
  configuredMcpKeys: string[];
  managedMcpKeys: string[];
}

export interface DesiredMcpEntry {
  id: string;
  item: McpServerItem;
  allocation: McpHarnessAllocation;
}

export interface HarnessDesiredState {
  harnessId: HarnessId;
  skills: Array<{ id: string; canonicalPath: string }>;
  mcps: DesiredMcpEntry[];
  disabledMcpIds?: string[];
  gatewayEntry?: {
    id: string;
    url: string;
  };
  /**
   * Item keys (`skill:<id>` / `mcp:<id>`) to leave exactly as they are on disk: no action is
   * planned for them and their manifest ownership does not change.
   */
  heldKeys?: string[];
}

export interface HarnessAdapter {
  readonly id: HarnessId;
  readonly displayName: string;
  readonly skillsDir: string;
  readonly configPath: string;
  detect(): Promise<HarnessDetectionResult>;
  readCurrentState(): Promise<HarnessCurrentState>;
  planSync(desired: HarnessDesiredState): Promise<SyncPlan>;
  applySync(plan: SyncPlan, backupDir: string): Promise<ApplyResult>;
  verifyLive(): Promise<VerificationResult>;
  /** Fingerprint of what the Hub wants for each item (`skill:<id>` / `mcp:<id>`); absent = nothing. */
  intentFingerprints(desired: HarnessDesiredState): Record<string, string>;
  /** Fingerprint of what is on disk right now for each given item key ('absent' when missing). */
  diskFingerprints(keys: string[]): Promise<Record<string, string>>;
  /** The on-disk MCP entry for `id`, parsed in this harness's dialect (undefined when absent). */
  readDiskMcp(id: string): Promise<RawDiscoveredMcp | undefined>;
}

export function buildDesiredStateForHarness(
  registry: RegistryFile,
  harnessId: HarnessId,
  options?: { includeGateway?: boolean }
): HarnessDesiredState {
  const skills: Array<{ id: string; canonicalPath: string }> = [];
  const harnessSkillsDir = registry.harnesses[harnessId]?.skillsDir;
  for (const skill of registry.skills) {
    if (!registry.allocations.skills[skill.id]?.[harnessId]) continue;
    // The harness already ships its own real copy in a nested folder (Hermes categories, Claude
    // plugin-synced skills): linking another copy at the top level would load the skill twice.
    if (harnessSkillsDir && skill.locations.some((loc) => !loc.isSymlink && isNestedInside(harnessSkillsDir, loc.path))) {
      continue;
    }
    skills.push({ id: skill.id, canonicalPath: skill.canonicalPath });
  }

  const mcps: DesiredMcpEntry[] = [];
  const disabledMcpIds: string[] = [];
  let hasGatewayMcp = false;
  for (const item of registry.mcps) {
    const alloc = registry.allocations.mcps[item.id]?.[harnessId];
    if (!alloc) {
      // No decision recorded for this harness yet (e.g. a newly connected harness before its first
      // scan): leave whatever is on disk alone instead of treating it as "disabled" and removing it.
      continue;
    }
    if (!alloc.enabled) {
      disabledMcpIds.push(item.id);
      continue;
    }
    if (alloc.mode === 'gateway') {
      hasGatewayMcp = true;
      disabledMcpIds.push(item.id);
    } else {
      mcps.push({ id: item.id, item, allocation: alloc });
    }
  }

  const settings = registry.harnesses[harnessId];
  const wantGateway =
    options?.includeGateway !== false && (hasGatewayMcp || settings?.exposeSkillsMcp);

  const gatewayEntry =
    wantGateway && settings?.gatewayUrl
      ? { id: 'harness-hub', url: settings.gatewayUrl }
      : undefined;

  return {
    harnessId,
    skills,
    mcps,
    disabledMcpIds,
    gatewayEntry,
  };
}

/** True when `child` lives inside `parentDir` at least two levels deep (not a top-level entry). */
function isNestedInside(parentDir: string, child: string): boolean {
  const rel = path.relative(parentDir, child);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return rel.split(path.sep).length >= 2;
}
