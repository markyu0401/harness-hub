import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { BUILTIN_HARNESS_DESCRIPTORS } from './builtin.js';
import {
  HarnessDescriptorSchema,
  type HarnessDescriptor,
  type HarnessUiInfo,
  type ResolvedHarness,
} from './descriptor.js';

export function expandHome(p: string, homeDir: string): string {
  if (p === '~') return homeDir;
  if (p.startsWith('~/')) return path.join(homeDir, p.slice(2));
  return p;
}

/** Expand a path containing at most one `*` segment to the sorted list of existing directories. */
function expandWhen(pattern: string): string[] {
  const segments = pattern.split(path.sep);
  const starIdx = segments.indexOf('*');
  if (starIdx === -1) {
    return isDir(pattern) ? [pattern] : [];
  }
  const parent = segments.slice(0, starIdx).join(path.sep) || path.sep;
  const rest = segments.slice(starIdx + 1);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(parent, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.isDirectory())
    .map((e) => path.join(parent, e.name, ...rest))
    .filter(isDir);
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Rank a candidate config: non-empty files first, then most recently modified. */
function configScore(configPath: string): [number, number] {
  try {
    const st = fs.statSync(configPath);
    return [st.size > 0 ? 1 : 0, st.mtimeMs];
  } catch {
    return [-1, 0];
  }
}

export function resolveHarness(descriptor: HarnessDescriptor, homeDir: string): ResolvedHarness {
  for (const loc of descriptor.locations) {
    const fillWith = (whenDir: string | undefined) => (p: string) =>
      expandHome(whenDir ? p.replaceAll('{when}', whenDir) : p, homeDir);
    if (!loc.when) {
      const fill = fillWith(undefined);
      return { descriptor, skillsDir: fill(loc.skillsDir), configPath: fill(loc.configPath) };
    }
    const matches = expandWhen(expandHome(loc.when, homeDir));
    if (matches.length === 0) continue;
    // Several matches (e.g. multiple T3 provider profiles): prefer the one actually in use.
    const candidates = matches.map((dir) => {
      const fill = fillWith(dir);
      return { skillsDir: fill(loc.skillsDir), configPath: fill(loc.configPath) };
    });
    candidates.sort((x, y) => {
      const [ax, am] = configScore(x.configPath);
      const [bx, bm] = configScore(y.configPath);
      return bx - ax || bm - am;
    });
    return { descriptor, ...candidates[0]! };
  }
  // Every candidate had an unmatched `when`: fall back to the last candidate's paths.
  const last = descriptor.locations[descriptor.locations.length - 1]!;
  return {
    descriptor,
    skillsDir: expandHome(last.skillsDir, homeDir),
    configPath: expandHome(last.configPath, homeDir),
  };
}

export interface LoadedHarnessCatalog {
  descriptors: HarnessDescriptor[];
  /** Problems found in user descriptor files (invalid YAML/schema); never fatal. */
  errors: Array<{ file: string; error: string }>;
}

export function getHarnessDescriptorsDir(hubDir: string): string {
  return path.join(hubDir, 'harnesses');
}

/**
 * Built-in descriptors plus user descriptors from `<hubDir>/harnesses/*.yaml|*.yml|*.json`.
 * A user descriptor with the same id as a built-in replaces it.
 */
export function loadHarnessCatalog(hubDir: string): LoadedHarnessCatalog {
  const byId = new Map<string, HarnessDescriptor>();
  for (const raw of BUILTIN_HARNESS_DESCRIPTORS) {
    const d = HarnessDescriptorSchema.parse(raw);
    byId.set(d.id, d);
  }

  const errors: LoadedHarnessCatalog['errors'] = [];
  const dir = getHarnessDescriptorsDir(hubDir);
  let files: string[] = [];
  try {
    files = fs
      .readdirSync(dir)
      .filter((f) => /\.(ya?ml|json)$/i.test(f))
      .sort();
  } catch {
    files = [];
  }
  for (const file of files) {
    const full = path.join(dir, file);
    try {
      const text = fs.readFileSync(full, 'utf8');
      const parsed = file.endsWith('.json') ? JSON.parse(text) : YAML.parse(text);
      const d = HarnessDescriptorSchema.parse(parsed);
      byId.set(d.id, d);
    } catch (err) {
      errors.push({ file: full, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return { descriptors: Array.from(byId.values()), errors };
}

export const BUILTIN_HARNESS_IDS: readonly string[] = BUILTIN_HARNESS_DESCRIPTORS.map((d) => d.id);

export function toHarnessUiInfo(d: HarnessDescriptor): HarnessUiInfo {
  return {
    id: d.id,
    displayName: d.displayName,
    shortName: d.shortName ?? d.displayName,
    tagline: d.tagline ?? '',
    accent: d.accent ?? 'zinc',
    builtin: BUILTIN_HARNESS_IDS.includes(d.id),
  };
}
