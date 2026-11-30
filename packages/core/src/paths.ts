import os from 'node:os';
import path from 'node:path';
import { loadHarnessCatalog, resolveHarness } from './harnesses/loader.js';
import type { HostPaths } from './types.js';

/**
 * Resolve all host paths for HarnessHub.
 * Supports passing a custom `homeDir` so tests run cleanly in isolated temp sandboxes.
 */
export function resolveHostPaths(options?: {
  homeDir?: string;
  hubDir?: string;
}): HostPaths {
  const homeDir = path.resolve(options?.homeDir ?? os.homedir());
  const hubDir = path.resolve(options?.hubDir ?? path.join(homeDir, '.harness-hub'));
  const catalog = loadHarnessCatalog(hubDir);
  const harnessList = catalog.descriptors.map((d) => resolveHarness(d, homeDir));

  // Shared pool first; built-ins keep their historical scan order, extra harnesses follow.
  const scanOrder = ['hermes', 'opencode', 'codex', 'claude', 'antigravity'];
  const orderedForScan = [...harnessList].sort((a, b) => {
    const ia = scanOrder.indexOf(a.descriptor.id);
    const ib = scanOrder.indexOf(b.descriptor.id);
    return (ia === -1 ? scanOrder.length : ia) - (ib === -1 ? scanOrder.length : ib);
  });
  const skillScanDirs: HostPaths['skillScanDirs'] = [
    { source: 'agents', dir: path.join(homeDir, '.agents', 'skills') },
  ];
  const seenDirs = new Set(skillScanDirs.map((s) => s.dir));
  for (const h of orderedForScan) {
    if (seenDirs.has(h.skillsDir)) continue;
    seenDirs.add(h.skillsDir);
    skillScanDirs.push({ source: h.descriptor.id, dir: h.skillsDir });
  }
  const geminiSkillsDir = path.join(homeDir, '.gemini', 'config', 'skills');
  if (!seenDirs.has(geminiSkillsDir)) {
    skillScanDirs.push({ source: 'gemini', dir: geminiSkillsDir });
  }

  return {
    homeDir,
    hubDir,
    registryPath: path.join(hubDir, 'registry.yaml'),
    backupsDir: path.join(hubDir, 'backups'),
    canonicalSkillsDir: path.join(hubDir, 'skills'),
    skillScanDirs,
    harnessIds: harnessList.map((h) => h.descriptor.id),
    harnessList,
    harnesses: Object.fromEntries(
      harnessList.map((h) => [h.descriptor.id, { skillsDir: h.skillsDir, configPath: h.configPath }])
    ),
    harnessCatalogErrors: catalog.errors,
  };
}
