import type { HarnessDescriptorInput } from './descriptor.js';

/**
 * Built-in harness catalog. Paths use `~` for the home directory.
 * Users can add or override harnesses with YAML files in `~/.harness-hub/harnesses/*.yaml`.
 */
export const BUILTIN_HARNESS_DESCRIPTORS: HarnessDescriptorInput[] = [
  {
    id: 'codex',
    displayName: 'Codex',
    tagline: 'OpenAI Codex CLI & App',
    accent: 'emerald',
    detect: { bins: ['codex'], paths: ['~/.codex'] },
    locations: [{ skillsDir: '~/.codex/skills', configPath: '~/.codex/config.toml' }],
    mcp: { format: 'toml', keyPath: ['mcp_servers'], dialect: 'codex' },
    liveProbe: 'codex-app-server',
  },
  {
    id: 'opencode',
    displayName: 'OpenCode',
    tagline: 'Model-agnostic coding CLI',
    accent: 'sky',
    detect: { bins: ['opencode'], paths: ['~/.config/opencode'] },
    locations: [
      {
        skillsDir: '~/.config/opencode/skills',
        configPath: '~/.config/opencode/opencode.json',
      },
    ],
    mcp: { format: 'json', keyPath: ['mcp'], dialect: 'opencode' },
  },
  {
    id: 'antigravity',
    displayName: 'Antigravity',
    shortName: 'AGY',
    tagline: 'T3 Code / ACP agent',
    accent: 'violet',
    detect: { bins: ['agy'], paths: ['~/.gemini/antigravity', '~/.t3/userdata/providers/antigravity'] },
    locations: [
      {
        when: '~/.t3/userdata/providers/antigravity/*/config',
        skillsDir: '{when}/skills',
        configPath: '{when}/mcp_config.json',
      },
      {
        skillsDir: '~/.gemini/config/skills',
        configPath: '~/.gemini/antigravity/mcp_config.json',
      },
    ],
    mcp: {
      format: 'json',
      keyPath: ['mcpServers'],
      dialect: 'standard',
      urlKey: 'serverUrl',
      headerEnvExpansion: false,
    },
  },
  {
    id: 'hermes',
    displayName: 'Hermes',
    tagline: 'Autonomous personal agent',
    accent: 'amber',
    detect: { bins: ['hermes'], paths: ['~/.hermes'] },
    locations: [{ skillsDir: '~/.hermes/skills', configPath: '~/.hermes/config.yaml' }],
    mcp: { format: 'yaml', keyPath: ['mcp_servers'], dialect: 'hermes' },
    envFile: '~/.hermes/.env',
  },
  {
    id: 'claude',
    displayName: 'Claude Code',
    shortName: 'Claude',
    tagline: 'Anthropic Claude Code CLI',
    accent: 'orange',
    detect: { bins: ['claude'], paths: ['~/.claude'] },
    locations: [{ skillsDir: '~/.claude/skills', configPath: '~/.claude.json' }],
    mcp: {
      format: 'json',
      keyPath: ['mcpServers'],
      dialect: 'standard',
      urlKey: 'url',
      typeField: true,
    },
    liveProbe: 'claude-mcp-list',
  },
];
