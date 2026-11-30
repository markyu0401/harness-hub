import type { HostPaths } from '../types.js';
import { DescriptorHarnessAdapter } from './base-adapter.js';
import type { HarnessAdapter } from './types.js';

export * from './types.js';
export * from './manifest.js';
export * from './symlink-sync.js';
export * from './dialect.js';
export { DescriptorHarnessAdapter } from './base-adapter.js';
export type { ConfigPlanOutput, ExtendedSyncPlan } from './base-adapter.js';
export { getDialect } from './dialects.js';
export { parseMcpConfig, validateConfigText } from './config-format.js';

/** One adapter per harness known to this host (built-in catalog + user descriptors). */
export function createAdapters(paths: HostPaths): Record<string, HarnessAdapter> {
  return Object.fromEntries(
    paths.harnessList.map((h) => [h.descriptor.id, new DescriptorHarnessAdapter(h, paths.homeDir)])
  );
}
