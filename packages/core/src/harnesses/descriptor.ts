import { z } from 'zod';

/**
 * A HarnessDescriptor is plain data describing how HarnessHub talks to one agent harness:
 * where it keeps skills, which file/format/key holds its MCP servers, and which MCP entry
 * dialect it speaks. Adding a harness that uses the common `mcpServers` shape needs no code.
 */
export const McpDialectSchema = z.enum(['standard', 'codex', 'opencode', 'hermes']);
export type McpDialect = z.infer<typeof McpDialectSchema>;

export const HarnessLocationSchema = z.object({
  /** Optional directory that must exist for this candidate to apply. One `*` segment is allowed; `{when}` in other fields expands to the matched directory. */
  when: z.string().optional(),
  skillsDir: z.string(),
  configPath: z.string(),
});
export type HarnessLocation = z.infer<typeof HarnessLocationSchema>;

export const HarnessDescriptorSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'id must be lowercase letters, digits or dashes'),
  displayName: z.string().min(1),
  shortName: z.string().optional(),
  tagline: z.string().optional(),
  accent: z.string().optional(),
  detect: z
    .object({
      bins: z.array(z.string()).default([]),
      paths: z.array(z.string()).default([]),
    })
    .default({ bins: [], paths: [] }),
  /** Candidate locations, first match wins; the last entry should have no `when` and acts as the default. */
  locations: z.array(HarnessLocationSchema).min(1),
  mcp: z.object({
    format: z.enum(['json', 'toml', 'yaml']),
    /** Path of the object holding MCP servers inside the config, e.g. ["mcpServers"]. */
    keyPath: z.array(z.string()).min(1),
    dialect: McpDialectSchema.default('standard'),
    /** standard dialect: key that holds a remote server URL (e.g. `url`, `serverUrl`). */
    urlKey: z.string().default('url'),
    /** standard dialect: write `type: stdio|http|sse` on each entry. */
    typeField: z.boolean().default(false),
    /** Whether the harness expands `${ENV_VAR}` inside HTTP headers itself. */
    headerEnvExpansion: z.boolean().default(true),
  }),
  /** Extra dotenv-style file whose keys count as available env vars for Direct-mode MCPs. */
  envFile: z.string().optional(),
  /** Built-in live probe to run during Verify Live. */
  liveProbe: z.enum(['codex-app-server', 'claude-mcp-list']).optional(),
});
export type HarnessDescriptor = z.infer<typeof HarnessDescriptorSchema>;
export type HarnessDescriptorInput = z.input<typeof HarnessDescriptorSchema>;

/** A descriptor resolved against a concrete host (home dir expanded, location chosen). */
export interface ResolvedHarness {
  descriptor: HarnessDescriptor;
  skillsDir: string;
  configPath: string;
}

/** Subset of descriptor metadata the Web UI needs to render a harness. */
export interface HarnessUiInfo {
  id: string;
  displayName: string;
  shortName: string;
  tagline: string;
  accent: string;
  builtin: boolean;
}
