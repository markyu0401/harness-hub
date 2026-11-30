import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildDesiredStateForHarness,
  createAdapters,
  discoverAndMergeRegistry,
  parseClaudeMcpList,
  resolveHostPaths,
  type ExtendedSyncPlan,
} from '../index.js';

const tempDirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-hub-desc-'));
  tempDirs.push(dir);
  return dir;
}

async function writeFile(p: string, text: string): Promise<void> {
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, text, 'utf8');
}

async function writeSkill(dir: string, name: string): Promise<void> {
  await writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${name} skill\n---\n\n# ${name}\n`
  );
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Declarative harness descriptors', () => {
  it('onboards a harness from a YAML descriptor alone (no adapter code)', async () => {
    const home = await makeTempHome();
    await writeSkill(path.join(home, '.agents', 'skills', 'brainstorming'), 'brainstorming');
    await writeFile(
      path.join(home, '.toyagent', 'settings.json'),
      JSON.stringify({ theme: 'dark', tools: { mcpServers: { keepme: { command: 'keep' } } } }, null, 2)
    );
    await writeFile(
      path.join(home, '.harness-hub', 'harnesses', 'toyagent.yaml'),
      [
        'id: toyagent',
        'displayName: Toy Agent',
        'detect: { paths: [~/.toyagent] }',
        'locations:',
        '  - skillsDir: ~/.toyagent/skills',
        '    configPath: ~/.toyagent/settings.json',
        'mcp:',
        '  format: json',
        '  keyPath: [tools, mcpServers]',
        '  urlKey: httpUrl',
        '',
      ].join('\n')
    );

    const paths = resolveHostPaths({ homeDir: home });
    expect(paths.harnessIds).toContain('toyagent');
    expect(paths.harnessCatalogErrors).toEqual([]);

    const registry = await discoverAndMergeRegistry(paths);
    // Existing on-disk MCP is discovered and attributed to the new harness.
    const keep = registry.mcps.find((m) => m.id === 'keepme')!;
    expect(keep.discoveredIn).toEqual(['toyagent']);
    expect(registry.allocations.mcps.keepme!.toyagent!.enabled).toBe(true);

    registry.allocations.skills.brainstorming!.toyagent = true;
    registry.mcps.push({
      id: 'remote-docs',
      name: 'remote-docs',
      transport: 'http',
      url: 'https://docs.example/mcp',
      authType: 'none',
      discoveredIn: [],
    });
    for (const h of paths.harnessIds) {
      registry.allocations.mcps['remote-docs'] = {
        ...registry.allocations.mcps['remote-docs'],
        [h]: { enabled: h === 'toyagent', mode: 'direct' },
      };
    }

    const adapter = createAdapters(paths).toyagent!;
    const plan = await adapter.planSync(
      buildDesiredStateForHarness(registry, 'toyagent', { includeGateway: false })
    );
    expect(plan.actions.map((a) => a.summary)).toEqual([
      "Link skill 'brainstorming'",
      "Add MCP 'remote-docs'",
    ]);
    const res = await adapter.applySync(plan, paths.backupsDir);
    expect(res.errors).toEqual([]);

    const written = JSON.parse(await fs.readFile(path.join(home, '.toyagent', 'settings.json'), 'utf8'));
    expect(written.theme).toBe('dark');
    expect(written.tools.mcpServers).toEqual({
      keepme: { command: 'keep' },
      'remote-docs': { httpUrl: 'https://docs.example/mcp' },
    });
    const link = path.join(home, '.toyagent', 'skills', 'brainstorming');
    expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
  });

  it('reports invalid user descriptors without breaking built-in harnesses', async () => {
    const home = await makeTempHome();
    await writeFile(path.join(home, '.harness-hub', 'harnesses', 'broken.yaml'), 'id: Bad Id!\n');
    const paths = resolveHostPaths({ homeDir: home });
    expect(paths.harnessIds).toEqual(['codex', 'opencode', 'antigravity', 'hermes', 'claude']);
    expect(paths.harnessCatalogErrors).toHaveLength(1);
  });

  it('picks the in-use profile when a location pattern matches several directories', async () => {
    const home = await makeTempHome();
    const root = path.join(home, '.t3', 'userdata', 'providers', 'antigravity');
    await writeFile(path.join(root, 'aaa', 'config', 'mcp_config.json'), '');
    await writeFile(path.join(root, 'bbb', 'config', 'mcp_config.json'), '{"mcpServers":{}}');
    const paths = resolveHostPaths({ homeDir: home });
    expect(paths.harnesses.antigravity!.configPath).toBe(
      path.join(root, 'bbb', 'config', 'mcp_config.json')
    );
  });
});

describe('Claude Code harness', () => {
  async function setupClaudeHome() {
    const home = await makeTempHome();
    await fs.mkdir(path.join(home, '.claude', 'skills'), { recursive: true });
    const claudeJson = {
      numStartups: 42,
      projects: { '/repo': { allowedTools: [] } },
      mcpServers: {
        arxiv: { type: 'stdio', command: '/bin/arxiv', args: [] },
        'harness-hub': { type: 'http', url: 'http://127.0.0.1:4310/mcp/antigravity' },
        docs: { type: 'http', url: 'https://docs.example/mcp', oauth: { clientId: 'abc' } },
      },
    };
    await writeFile(path.join(home, '.claude.json'), JSON.stringify(claudeJson, null, 2));
    return home;
  }

  it('discovers ~/.claude.json MCPs and only rewrites the entry that changed', async () => {
    const home = await setupClaudeHome();
    const paths = resolveHostPaths({ homeDir: home });
    const registry = await discoverAndMergeRegistry(paths);
    expect(registry.mcps.find((m) => m.id === 'docs')!.discoveredIn).toEqual(['claude']);

    const adapter = createAdapters(paths).claude!;
    const plan = await adapter.planSync(buildDesiredStateForHarness(registry, 'claude'));
    // Only the borrowed gateway entry moves to Claude's own endpoint.
    expect(plan.actions.map((a) => a.summary)).toEqual(["Update MCP 'harness-hub'"]);

    // Claude Code writes to its own config between plan and apply; that write must survive.
    const live = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8'));
    live.numStartups = 43;
    await fs.writeFile(path.join(home, '.claude.json'), JSON.stringify(live, null, 2));

    const res = await adapter.applySync(plan as ExtendedSyncPlan, paths.backupsDir);
    expect(res.errors).toEqual([]);
    const after = JSON.parse(await fs.readFile(path.join(home, '.claude.json'), 'utf8'));
    expect(after.numStartups).toBe(43);
    expect(after.projects).toEqual({ '/repo': { allowedTools: [] } });
    expect(after.mcpServers['harness-hub']).toEqual({
      type: 'http',
      url: 'http://127.0.0.1:4310/mcp/claude',
    });
    // Untouched entries keep their exact spelling, including harness-specific fields.
    expect(after.mcpServers.arxiv).toEqual({ type: 'stdio', command: '/bin/arxiv', args: [] });
    expect(after.mcpServers.docs.oauth).toEqual({ clientId: 'abc' });
  });

  it('leaves MCPs alone for a harness with no recorded allocation yet', async () => {
    const home = await setupClaudeHome();
    const paths = resolveHostPaths({ homeDir: home });
    const registry = await discoverAndMergeRegistry(paths);
    // Simulate a registry written before Claude was a known harness.
    for (const row of Object.values(registry.allocations.mcps)) delete row.claude;
    delete registry.harnesses.claude;
    const plan = await createAdapters(paths).claude!.planSync(
      buildDesiredStateForHarness(registry, 'claude')
    );
    expect(plan.actions).toEqual([]);
  });

  it('does not re-link skills Claude already ships in nested plugin folders', async () => {
    const home = await setupClaudeHome();
    await writeSkill(path.join(home, '.agents', 'skills', 'pdf'), 'pdf');
    await writeSkill(path.join(home, '.claude', 'skills', 'synced', 'plugin-1', 'pdf'), 'pdf');
    const paths = resolveHostPaths({ homeDir: home });
    const registry = await discoverAndMergeRegistry(paths);
    expect(registry.allocations.skills.pdf!.claude).toBe(true);
    const desired = buildDesiredStateForHarness(registry, 'claude');
    expect(desired.skills.map((s) => s.id)).not.toContain('pdf');
  });

  it('parses `claude mcp list` health output', () => {
    const probes = parseClaudeMcpList(
      [
        'Checking MCP server health…',
        '',
        'hindsight: node /x/mcp-server.js - ✔ Connected',
        'docs: https://docs.example/mcp (HTTP) - ⚠ Needs authentication',
        'broken: /bin/nope - ✗ Failed to connect',
      ].join('\n')
    );
    expect(probes.map((p) => [p.id, p.status])).toEqual([
      ['hindsight', 'healthy'],
      ['docs', 'auth_required'],
      ['broken', 'error'],
    ]);
  });
});

describe('Cross-harness MCP merge', () => {
  it('pins per-harness env and transport so one harness never inherits another harness entry', async () => {
    const home = await makeTempHome();
    await writeFile(
      path.join(home, '.codex', 'config.toml'),
      '[mcp_servers.memory]\ncommand = "node"\nargs = ["mem.js"]\nenv = { CALLER = "codex" }\n'
    );
    await writeFile(
      path.join(home, '.hermes', 'config.yaml'),
      'mcp_servers:\n  memory:\n    url: http://127.0.0.1:8888/mcp\n    enabled: true\n    tools:\n      include: [recall]\n'
    );
    await writeFile(
      path.join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { memory: { type: 'stdio', command: 'node', args: ['mem.js'], env: { CALLER: 'claude' } } },
      })
    );
    const paths = resolveHostPaths({ homeDir: home });
    const registry = await discoverAndMergeRegistry(paths);
    const adapters = createAdapters(paths);
    for (const h of ['codex', 'hermes', 'claude']) {
      const plan = await adapters[h]!.planSync(
        buildDesiredStateForHarness(registry, h, { includeGateway: false })
      );
      expect({ h, actions: plan.actions }).toEqual({ h, actions: [] });
    }
  });
});
