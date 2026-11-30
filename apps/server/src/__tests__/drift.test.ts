import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHarnessHubApp } from '../app.js';

const tempDirs: string[] = [];

async function makeTempHome(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'harness-hub-drift-test-'));
  tempDirs.push(dir);
  return dir;
}

async function writeSkill(dir: string, name: string): Promise<void> {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name} skill\n---\n\n# ${name}\n`);
}

afterEach(async () => {
  delete process.env.HARNESS_HUB_SKIP_CODEX_CLI;
  while (tempDirs.length > 0) {
    await fs.rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('External changes (drift)', () => {
  it('keeps external changes out of Apply and resolves each one by accept or revert', async () => {
    process.env.HARNESS_HUB_SKIP_CODEX_CLI = '1';
    const home = await makeTempHome();
    await writeSkill(path.join(home, '.agents', 'skills', 'alpha'), 'alpha');
    await writeSkill(path.join(home, '.agents', 'skills', 'beta'), 'beta');
    const hermesConfig = path.join(home, '.hermes', 'config.yaml');
    await fs.mkdir(path.dirname(hermesConfig), { recursive: true });
    await fs.writeFile(
      hermesConfig,
      // JSON is valid YAML.
      JSON.stringify({
        model: 'x',
        mcp_servers: {
          memory: { url: 'http://127.0.0.1:7777/mcp', enabled: true, tools: { include: ['recall'] } },
        },
      })
    );

    const { app } = await createHarnessHubApp({ homeDir: home, port: 0, skipServiceControl: true });
    const state = async () => (await app.inject({ method: 'GET', url: '/api/state' })).json();
    const resolve = (harnessId: string, key: string, action: 'accept' | 'revert') =>
      app.inject({ method: 'POST', url: '/api/drift/resolve', payload: { harnessId, key, action } });
    try {
      // Fresh install: everything the Hub wants to set up is a pending change, nothing is drift.
      await app.inject({
        method: 'PATCH',
        url: '/api/allocations/skill',
        payload: { skillId: 'alpha', harnessId: 'hermes', assigned: true },
      });
      let s = await state();
      expect(s.drift).toEqual([]);
      expect(s.pendingChangesCount).toBeGreaterThan(0);
      expect((await app.inject({ method: 'POST', url: '/api/apply' })).statusCode).toBe(200);
      expect((await state()).pendingChangesCount).toBe(0);

      // Something else repoints the managed link and drops the MCP tool filter.
      const alphaLink = path.join(home, '.hermes', 'skills', 'alpha');
      const elsewhere = path.join(home, 'elsewhere', 'alpha');
      await writeSkill(elsewhere, 'alpha');
      await fs.unlink(alphaLink);
      await fs.symlink(elsewhere, alphaLink, 'dir');
      await fs.writeFile(
        hermesConfig,
        JSON.stringify({
          model: 'x',
          mcp_servers: {
            memory: { url: 'http://127.0.0.1:7777/mcp', enabled: true },
            'harness-hub': { url: s.registry.harnesses.hermes.gatewayUrl, enabled: true },
          },
        })
      );

      // A new user edit is pending; the external edits are drift, not pending.
      await app.inject({
        method: 'PATCH',
        url: '/api/allocations/skill',
        payload: { skillId: 'beta', harnessId: 'hermes', assigned: true },
      });
      s = await state();
      expect(s.drift.map((d: { key: string }) => d.key).sort()).toEqual(['mcp:memory', 'skill:alpha']);
      const pending = s.plans.hermes.actions.filter((a: { kind: string }) => a.kind !== 'symlink_skip_unmanaged');
      expect(pending.map((a: { itemKey: string }) => a.itemKey)).toEqual(['skill:beta']);

      // Apply only applies the user's own change and leaves the external ones alone.
      await app.inject({ method: 'POST', url: '/api/apply' });
      expect(await fs.realpath(alphaLink)).toBe(await fs.realpath(elsewhere));
      expect((await fs.lstat(path.join(home, '.hermes', 'skills', 'beta'))).isSymbolicLink()).toBe(true);
      expect(await fs.readFile(hermesConfig, 'utf8')).not.toContain('recall');
      expect((await state()).drift).toHaveLength(2);

      // Accept the MCP change: the registry takes the on-disk entry, the config is not touched.
      const before = await fs.readFile(hermesConfig, 'utf8');
      const acceptRes = await resolve('hermes', 'mcp:memory', 'accept');
      expect(acceptRes.statusCode).toBe(200);
      expect(acceptRes.json().registry.allocations.mcps.memory.hermes.enabledTools).toEqual([]);
      expect(acceptRes.json().drift.map((d: { key: string }) => d.key)).toEqual(['skill:alpha']);
      expect(await fs.readFile(hermesConfig, 'utf8')).toBe(before);

      // Revert the link: only that item is restored, with a backup.
      const backupsBefore = (await state()).backups.length;
      const revertRes = await resolve('hermes', 'skill:alpha', 'revert');
      expect(revertRes.statusCode).toBe(200);
      expect(revertRes.json().drift).toEqual([]);
      expect(revertRes.json().pendingChangesCount).toBe(0);
      expect(revertRes.json().backups.length).toBe(backupsBefore + 1);
      expect(await fs.realpath(alphaLink)).toBe(
        await fs.realpath(path.join(home, '.agents', 'skills', 'alpha'))
      );

      // Already resolved items are rejected.
      expect((await resolve('hermes', 'skill:alpha', 'accept')).statusCode).toBe(409);
    } finally {
      await app.close();
    }
  });

  it('pins an accepted change the registry cannot express until disk changes again', async () => {
    process.env.HARNESS_HUB_SKIP_CODEX_CLI = '1';
    const home = await makeTempHome();
    await writeSkill(path.join(home, '.agents', 'skills', 'alpha'), 'alpha');

    let hub = await createHarnessHubApp({ homeDir: home, port: 0, skipServiceControl: true });
    await hub.app.inject({
      method: 'PATCH',
      url: '/api/allocations/skill',
      payload: { skillId: 'alpha', harnessId: 'codex', assigned: true },
    });
    await hub.app.inject({ method: 'POST', url: '/api/apply' });

    const link = path.join(home, '.codex', 'skills', 'alpha');
    for (const name of ['one', 'two']) await writeSkill(path.join(home, name, 'alpha'), 'alpha');
    await fs.unlink(link);
    await fs.symlink(path.join(home, 'one', 'alpha'), link, 'dir');

    const res = await hub.app.inject({
      method: 'POST',
      url: '/api/drift/resolve',
      payload: { harnessId: 'codex', key: 'skill:alpha', action: 'accept' },
    });
    expect(res.json().drift).toEqual([]);
    expect(res.json().pendingChangesCount).toBe(0);
    await hub.app.close();

    // The pin survives a restart, and a further external change shows up again.
    hub = await createHarnessHubApp({ homeDir: home, port: 0, skipServiceControl: true });
    try {
      expect((await hub.app.inject({ method: 'GET', url: '/api/state' })).json().drift).toEqual([]);
      await fs.unlink(link);
      await fs.symlink(path.join(home, 'two', 'alpha'), link, 'dir');
      const s = (await hub.app.inject({ method: 'GET', url: '/api/state' })).json();
      expect(s.drift.map((d: { key: string }) => d.key)).toEqual(['skill:alpha']);
    } finally {
      await hub.app.close();
    }
  });

  it('preserves harness fields HarnessHub does not model when it rewrites a Hermes entry', async () => {
    process.env.HARNESS_HUB_SKIP_CODEX_CLI = '1';
    const home = await makeTempHome();
    const hermesConfig = path.join(home, '.hermes', 'config.yaml');
    await fs.mkdir(path.dirname(hermesConfig), { recursive: true });
    await fs.writeFile(
      hermesConfig,
      JSON.stringify({ mcp_servers: { t3: { url: 'http://127.0.0.1:1/mcp', enabled: true, connect_timeout: 315 } } })
    );
    const { app } = await createHarnessHubApp({ homeDir: home, port: 0, skipServiceControl: true });
    try {
      // Unchanged entry: no plan just because of the unknown field.
      const s = (await app.inject({ method: 'GET', url: '/api/state' })).json();
      expect(s.plans.hermes.actions.filter((a: { itemKey?: string }) => a.itemKey === 'mcp:t3')).toEqual([]);

      // Changed entry: the update keeps connect_timeout.
      await app.inject({
        method: 'PATCH',
        url: '/api/allocations/mcp',
        payload: { mcpId: 't3', harnessId: 'hermes', disabledTools: ['danger'] },
      });
      await app.inject({ method: 'POST', url: '/api/apply' });
      const text = await fs.readFile(hermesConfig, 'utf8');
      expect(text).toMatch(/connect_timeout"?: 315/);
      expect(text).toContain('danger');
    } finally {
      await app.close();
    }
  });
});
