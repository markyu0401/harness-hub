import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import YAML from 'yaml';

export type ConfigFormat = 'json' | 'toml' | 'yaml';

/** A parsed harness config file with read/write access to the object at `keyPath`. */
export interface McpConfigDocument {
  /** Shallow copy of the servers object at keyPath (empty when missing). */
  servers(): Record<string, unknown>;
  /** Serialize the whole file after upserting/removing server entries. Untouched keys are preserved. */
  render(upserts: Map<string, unknown>, removals: Set<string>): string;
}

function getAt(root: unknown, keyPath: string[]): unknown {
  let cur = root;
  for (const k of keyPath) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

function setAt(root: Record<string, unknown>, keyPath: string[], value: unknown): void {
  let cur = root;
  for (const k of keyPath.slice(0, -1)) {
    const next = cur[k];
    if (!next || typeof next !== 'object' || Array.isArray(next)) {
      cur[k] = {};
    }
    cur = cur[k] as Record<string, unknown>;
  }
  cur[keyPath[keyPath.length - 1]!] = value;
}

function asObject(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? { ...(val as Record<string, unknown>) }
    : {};
}

/** Parse config text; throws on syntax errors (callers decide whether that is fatal). */
export function parseMcpConfig(
  format: ConfigFormat,
  keyPath: string[],
  text: string | undefined
): McpConfigDocument {
  const raw = text ?? '';
  if (format === 'yaml') {
    const doc = YAML.parseDocument(raw || '{}\n');
    const plain = doc.toJS() ?? {};
    return {
      servers: () => asObject(getAt(plain, keyPath)),
      render(upserts, removals) {
        for (const [id, entry] of upserts) doc.setIn([...keyPath, id], entry);
        for (const id of removals) doc.deleteIn([...keyPath, id]);
        return doc.toString();
      },
    };
  }

  const parsed: Record<string, unknown> = raw.trim()
    ? format === 'toml'
      ? (parseToml(raw) as Record<string, unknown>)
      : (JSON.parse(raw) as Record<string, unknown>)
    : {};
  return {
    servers: () => asObject(getAt(parsed, keyPath)),
    render(upserts, removals) {
      const servers = asObject(getAt(parsed, keyPath));
      for (const [id, entry] of upserts) servers[id] = entry;
      for (const id of removals) delete servers[id];
      setAt(parsed, keyPath, servers);
      return format === 'toml'
        ? stringifyToml(parsed) + '\n'
        : JSON.stringify(parsed, null, 2) + '\n';
    },
  };
}

/** Syntax check used by Verify Live. */
export function validateConfigText(format: ConfigFormat, text: string): void {
  if (format === 'toml') parseToml(text);
  else if (format === 'yaml') YAML.parse(text);
  else JSON.parse(text);
}
