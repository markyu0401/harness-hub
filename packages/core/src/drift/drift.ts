import fs from 'node:fs/promises';
import path from 'node:path';
import { buildDesiredStateForHarness, type HarnessAdapter, type HarnessDesiredState } from '../adapters/types.js';
import type { HarnessId, RegistryFile, SyncAction, SyncPlan } from '../types.js';

/**
 * Drift = a harness item whose on-disk state differs from what the Hub wants, although the Hub's
 * intent for it has not changed since the last apply. Something outside the Hub (an installer, the
 * harness itself, a hand edit) changed it. Drift is kept out of the normal Apply so applying your
 * own changes never silently reverts someone else's; each drift item is accepted or reverted on its own.
 *
 * To tell the two apart the Hub remembers, per harness, a fingerprint of its intent for every item
 * at the last apply (`intent`). Items the user chose to leave as they are on disk are pinned to the
 * disk fingerprint they had at that moment (`pins`) and stay quiet until disk or intent moves again.
 */
export interface DriftBaselineEntry {
  intent: Record<string, string>;
  pins: Record<string, { intent?: string; disk: string }>;
  updatedAt: string;
}

export interface DriftBaseline {
  version: 1;
  harnesses: Record<HarnessId, DriftBaselineEntry>;
}

export interface DriftItem {
  harnessId: HarnessId;
  /** `skill:<id>` or `mcp:<id>`. */
  key: string;
  kind: 'skill' | 'mcp';
  id: string;
  /** What "Restore Hub's version" would do. */
  actions: SyncAction[];
}

export interface HarnessDriftPlan {
  /** Only the user's own pending changes; drifted and pinned items are held as they are on disk. */
  plan: SyncPlan;
  drift: DriftItem[];
  /** Current intent fingerprints (becomes the baseline after a successful apply). */
  intent: Record<string, string>;
}

const BASELINE_FILE = 'drift-baseline.json';

export async function loadDriftBaseline(hubDir: string): Promise<DriftBaseline> {
  try {
    const parsed = JSON.parse(await fs.readFile(path.join(hubDir, BASELINE_FILE), 'utf8')) as DriftBaseline;
    if (parsed?.version === 1 && parsed.harnesses && typeof parsed.harnesses === 'object') return parsed;
  } catch {
    // Missing or unreadable: start fresh (every harness is bootstrapped on first plan).
  }
  return { version: 1, harnesses: {} };
}

export async function saveDriftBaseline(hubDir: string, baseline: DriftBaseline): Promise<void> {
  await fs.mkdir(hubDir, { recursive: true });
  const file = path.join(hubDir, BASELINE_FILE);
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  await fs.writeFile(tmp, JSON.stringify(baseline, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

/**
 * Baseline for a harness seen for the first time (no apply recorded yet). An item counts as already
 * applied when disk matches the Hub's intent, or when the Hub manages it (it is in the harness
 * manifest, so the Hub wrote it once and something else changed it since). Everything else the Hub
 * wants is a pending change, e.g. on a fresh install.
 */
export async function bootstrapBaselineEntry(
  adapter: HarnessAdapter,
  desired: HarnessDesiredState
): Promise<DriftBaselineEntry> {
  const intent = adapter.intentFingerprints(desired);
  const [plan, state] = await Promise.all([adapter.planSync(desired), adapter.readCurrentState()]);
  const managed = new Set([
    ...state.managedSkillNames.map((id) => `skill:${id}`),
    ...state.managedMcpKeys.map((id) => `mcp:${id}`),
  ]);
  const differing = new Set(actionableKeys(plan));
  const applied = Object.fromEntries(
    Object.entries(intent).filter(([k]) => !differing.has(k) || managed.has(k))
  );
  return { intent: applied, pins: {}, updatedAt: new Date().toISOString() };
}

function actionableKeys(plan: SyncPlan): string[] {
  return Array.from(
    new Set(
      plan.actions
        .filter((a) => a.kind !== 'symlink_skip_unmanaged' && a.itemKey)
        .map((a) => a.itemKey!)
    )
  );
}

function splitKey(key: string): { kind: 'skill' | 'mcp'; id: string } {
  const idx = key.indexOf(':');
  return { kind: key.slice(0, idx) === 'skill' ? 'skill' : 'mcp', id: key.slice(idx + 1) };
}

/**
 * Plan one harness and split the differences into the user's pending changes (returned as the
 * plan) and drift. With `only`, plan just that one item (used to revert a single drift item).
 */
export async function planHarnessWithDrift(
  adapter: HarnessAdapter,
  desired: HarnessDesiredState,
  entry: DriftBaselineEntry | undefined,
  options: { only?: string } = {}
): Promise<HarnessDriftPlan> {
  const intent = adapter.intentFingerprints(desired);
  const base = entry ?? (await bootstrapBaselineEntry(adapter, desired));
  const full = await adapter.planSync(desired);
  const keys = actionableKeys(full);

  if (options.only !== undefined) {
    const held = keys.filter((k) => k !== options.only);
    const plan = held.length > 0 ? await adapter.planSync({ ...desired, heldKeys: held }) : full;
    return { plan, drift: [], intent };
  }

  const disk = await adapter.diskFingerprints(keys);
  const driftKeys: string[] = [];
  const held: string[] = [];
  for (const k of keys) {
    if (intent[k] !== base.intent[k]) continue; // the user changed what they want: pending change
    held.push(k);
    const pin = base.pins[k];
    if (pin && pin.intent === intent[k] && pin.disk === disk[k]) continue; // accepted earlier
    driftKeys.push(k);
  }

  const plan = held.length > 0 ? await adapter.planSync({ ...desired, heldKeys: held }) : full;
  const drift = driftKeys.map((key) => ({
    harnessId: adapter.id,
    key,
    ...splitKey(key),
    actions: full.actions.filter((a) => a.itemKey === key),
  }));
  return { plan, drift, intent };
}

/**
 * Accept the on-disk state of one drift item. Where the registry can express what is on disk it is
 * updated (skill unassigned, MCP enabled/disabled with the harness's own settings and tool filter);
 * whatever is still different afterwards is pinned so it stays quiet until it changes again.
 * Mutates `registry`; returns the updated baseline entry for the harness.
 */
export async function acceptDrift(options: {
  registry: RegistryFile;
  adapter: HarnessAdapter;
  key: string;
  entry: DriftBaselineEntry | undefined;
}): Promise<{ registryChanged: boolean; entry: DriftBaselineEntry }> {
  const { registry, adapter, key } = options;
  const harnessId = adapter.id;
  const { kind, id } = splitKey(key);
  const before = buildDesiredStateForHarness(registry, harnessId);
  const entry = options.entry ?? (await bootstrapBaselineEntry(adapter, before));
  let registryChanged = false;

  if (kind === 'skill') {
    const diskState = (await adapter.diskFingerprints([key]))[key];
    const row = registry.allocations.skills[id];
    if (diskState === 'absent' && row?.[harnessId]) {
      // Someone removed the link: stop assigning the skill to this harness.
      registry.allocations.skills[id] = { ...row, [harnessId]: false };
      registryChanged = true;
    }
  } else {
    const item = registry.mcps.find((m) => m.id === id);
    if (item) {
      const raw = await adapter.readDiskMcp(id);
      const row = { ...(registry.allocations.mcps[id] ?? {}) };
      if (!raw) {
        row[harnessId] = { ...(row[harnessId] ?? { mode: 'direct' as const }), enabled: false };
      } else {
        row[harnessId] = {
          enabled: raw.enabled,
          mode: 'direct',
          // [] (not undefined) so item-level default filters do not come back.
          enabledTools: raw.enabledTools ?? [],
          disabledTools: raw.disabledTools ?? [],
        };
        item.harnessOverrides = {
          ...item.harnessOverrides,
          [harnessId]: {
            transport: raw.transport,
            command: raw.command,
            args: raw.args,
            url: raw.url,
            headers: raw.headers,
            env: raw.env,
          },
        };
        if (!item.discoveredIn.includes(harnessId)) item.discoveredIn = [...item.discoveredIn, harnessId];
      }
      registry.allocations.mcps[id] = row;
      registryChanged = true;
    }
  }

  const desired = buildDesiredStateForHarness(registry, harnessId);
  const intent = adapter.intentFingerprints(desired);
  const next: DriftBaselineEntry = {
    intent: { ...entry.intent },
    pins: { ...entry.pins },
    updatedAt: new Date().toISOString(),
  };
  if (intent[key] === undefined) delete next.intent[key];
  else next.intent[key] = intent[key];
  delete next.pins[key];

  const plan = await adapter.planSync(desired);
  if (actionableKeys(plan).includes(key)) {
    const disk = (await adapter.diskFingerprints([key]))[key]!;
    next.pins[key] = { intent: intent[key], disk };
  }
  return { registryChanged, entry: next };
}
