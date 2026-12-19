import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  catalog,
  chatMcpAccess,
  clearConnectorOverride,
  connectors,
  createSkill,
  deleteSkill,
  healPackages,
  importClaudeSkills,
  installSkillRepo,
  mcpServerNames,
  pluginResources,
  removeSkillRepo,
  removeConnector,
  saveConnector,
  setConnectorEnabled,
  setPluginResource,
  setSkillDisabled,
  subagentMcpConfig,
  type CustomizeEnv,
} from '../src/agent/customize';
import { setActiveLocale } from '../src/shared/i18n/runtime';

// These assertions read the host's Chinese messages.
setActiveLocale('zh');

/** pi also loads ~/.agents/skills, so only look at the skills this test made. */
const mine = (c: { skills: { name: string; disabled: boolean }[] }) =>
  c.skills.filter((s) => ['alpha', 'beta'].includes(s.name)).map((s) => [s.name, s.disabled]);

let root: string;
let env: CustomizeEnv;
beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-customize-'));
  const agentDir = path.join(root, 'agent');
  const project = path.join(root, 'project');
  fs.mkdirSync(path.join(agentDir, 'skills', 'alpha'), { recursive: true });
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, 'skills', 'alpha', 'SKILL.md'),
    '---\nname: alpha\ndescription: First skill\n---\nDo alpha.\n',
  );
  env = { agentDir, project, projectTrusted: true, claudeSkillsDeclined: false };
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('customize skills', () => {
  it('lists a skill, keeps it listed once disabled, and brings it back', async () => {
    const file = path.join(env.agentDir, 'skills', 'alpha', 'SKILL.md');
    expect(mine(await catalog(env))).toEqual([['alpha', false]]);
    const off = await setSkillDisabled(env, file, true);
    expect(mine(off)).toEqual([['alpha', true]]);
    const on = await setSkillDisabled(env, file, false);
    expect(mine(on)).toEqual([['alpha', false]]);
    expect(JSON.parse(fs.readFileSync(path.join(env.agentDir, 'settings.json'), 'utf8')).skills).toBeUndefined();
  });

  it('creates a project skill and rejects duplicates', async () => {
    const draft = { name: 'beta', description: 'Second', body: 'Do beta.', scope: 'project' as const };
    const made = await createSkill(env, draft);
    expect(made.skills.find((s) => s.name === 'beta')?.scope).toBe('project');
    await expect(createSkill(env, draft)).rejects.toThrow('已经有');
  });
});

describe("customize skills outside pi's folder", () => {
  const saved = { HOME: process.env.HOME, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
  let home: string;
  beforeAll(() => {
    home = path.join(root, 'home');
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'gamma'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.claude', 'skills', 'gamma', 'SKILL.md'),
      '---\nname: gamma\ndescription: From Claude\n---\nDo gamma.\n',
    );
    process.env.HOME = home;
    delete process.env.CLAUDE_CONFIG_DIR;
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('creates a skill in the shared .agents folder', async () => {
    const made = await createSkill(env, {
      name: 'delta',
      description: 'Shared',
      body: 'Do delta.',
      scope: 'user',
      home: 'agents',
    });
    expect(fs.existsSync(path.join(home, '.agents', 'skills', 'delta', 'SKILL.md'))).toBe(true);
    expect(made.dirs.agentsSkills).toBe(path.join(home, '.agents', 'skills'));
  });

  it('offers Claude Code skills without loading them, until imported or declined', async () => {
    const before = await catalog(env);
    expect(before.claudeSkills).toEqual({ dir: path.join(home, '.claude', 'skills'), count: 1 });
    expect(before.skills.some((s) => s.name === 'gamma')).toBe(false);
    expect((await catalog({ ...env, claudeSkillsDeclined: true })).claudeSkills).toBeNull();

    const after = await importClaudeSkills(env);
    expect(after.claudeSkills).toBeNull();
    expect(after.skills.find((s) => s.name === 'gamma')?.scope).toBe('user');
  });
});

describe('customize connectors', () => {
  it('saves, toggles, renames and removes an MCP server without touching other keys', async () => {
    const file = path.join(env.agentDir, 'mcp.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: {}, other: 1 }));
    let c = saveConnector(env, {
      name: 'docs',
      scope: 'user',
      transport: 'http',
      url: 'https://example.com/mcp',
      pairs: ['Authorization: Bearer ${T}'],
    });
    expect((await c).connectors).toMatchObject([{ name: 'docs', transport: 'http', enabled: true }]);
    expect((await c).connectors[0].chatAvailable).toBe(false);
    expect(connectors(env)).toEqual((await catalog(env)).connectors);
    c = setConnectorEnabled(env, 'docs', 'user', false);
    expect((await c).connectors[0].enabled).toBe(false);
    c = saveConnector(env, {
      originalName: 'docs',
      name: 'docs2',
      scope: 'user',
      transport: 'stdio',
      command: 'npx',
      args: ['-y', 'x'],
      pairs: ['K=V'],
    });
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    expect(saved.other).toBe(1);
    expect(saved.mcpServers).toEqual({ docs2: { command: 'npx', args: ['-y', 'x'], env: { K: 'V' }, enabled: false } });
    expect((await c).connectors[0].target).toBe('npx -y x');
    c = removeConnector(env, 'docs2', 'user');
    expect((await c).connectors).toEqual([]);
  });

  it('stores whether a connector is available in Chat, off by default', async () => {
    const file = path.join(env.agentDir, 'mcp.json');
    fs.writeFileSync(file, JSON.stringify({ mcpServers: {} }));
    try {
      let c = await saveConnector(env, {
        name: 'docs',
        scope: 'user',
        transport: 'http',
        url: 'https://example.com/mcp',
        chatAvailable: true,
      });
      expect(c.connectors[0].chatAvailable).toBe(true);
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.docs.chatAvailable).toBe(true);

      c = await saveConnector(env, {
        originalName: 'docs',
        name: 'docs',
        scope: 'user',
        transport: 'http',
        url: 'https://example.com/mcp',
        chatAvailable: false,
      });
      expect(c.connectors[0].chatAvailable).toBe(false);
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.docs.chatAvailable).toBeUndefined();
    } finally {
      fs.writeFileSync(file, JSON.stringify({ mcpServers: {} }));
    }
  });

  it('rejects bad input', () => {
    expect(() => saveConnector(env, { name: 'bad name', scope: 'user', transport: 'stdio', command: 'x' })).toThrow(
      Error,
    );
    expect(() => saveConnector(env, { name: 'ok', scope: 'user', transport: 'http', url: 'ftp://x' })).toThrow('http');
  });

  it('keeps fields the form does not edit and edits the advanced ones explicitly', async () => {
    const file = path.join(env.agentDir, 'mcp.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          raw: {
            url: 'https://example.com/mcp',
            headers: { Authorization: 'Bearer T' },
            protocol: '2026-07-28',
            timeout: 30,
            oauth: { clientId: 'keep-me' },
            toolExposure: { search: 'direct' },
            futureField: { nested: true },
          },
        },
      }),
    );
    await saveConnector(env, {
      originalName: 'raw',
      name: 'raw',
      scope: 'user',
      transport: 'http',
      url: 'https://example.com/mcp2',
      pairs: ['Authorization: Bearer U'],
      description: 'Docs',
    });
    let saved = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.raw;
    expect(saved).toMatchObject({
      url: 'https://example.com/mcp2',
      headers: { Authorization: 'Bearer U' },
      protocol: '2026-07-28',
      timeout: 30,
      oauth: { clientId: 'keep-me' },
      toolExposure: { search: 'direct' },
      futureField: { nested: true },
      description: 'Docs',
    });

    await saveConnector(env, {
      originalName: 'raw',
      name: 'raw',
      scope: 'user',
      transport: 'http',
      url: 'https://example.com/mcp2',
      pairs: [],
      timeout: 12,
      protocol: 'auto',
      toolExposure: { search: 'hidden' },
      oauth: { clientId: 'new' },
      auth: { provider: 'github' },
      description: '',
    });
    saved = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.raw;
    expect(saved.timeout).toBe(12);
    expect(saved.protocol).toBeUndefined();
    expect(saved.toolExposure).toEqual({ search: 'hidden' });
    expect(saved.oauth).toEqual({ clientId: 'new' });
    expect(saved.auth).toEqual({ provider: 'github' });
    expect(saved.headers).toBeUndefined();
    expect(saved.description).toBeUndefined();
    expect(saved.futureField).toEqual({ nested: true });

    await saveConnector(env, {
      originalName: 'raw',
      name: 'raw',
      scope: 'user',
      transport: 'http',
      url: 'https://example.com/mcp2',
      timeout: null,
      protocol: null,
      toolExposure: null,
      oauth: null,
      auth: null,
    });
    saved = JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.raw;
    expect(saved.timeout).toBeUndefined();
    expect(saved.toolExposure).toBeUndefined();
    expect(saved.oauth).toBeUndefined();
    expect(saved.auth).toBeUndefined();
    fs.writeFileSync(file, JSON.stringify({ mcpServers: {} }));
  });

  it('applies project overrides, lists them once and manages them', async () => {
    const userFile = path.join(env.agentDir, 'mcp.json');
    const projectFile = path.join(env.project!, '.pi', 'mcp.json');
    fs.mkdirSync(path.dirname(projectFile), { recursive: true });
    try {
      fs.writeFileSync(userFile, JSON.stringify({ mcpServers: { docs: { url: 'https://example.com/mcp' } } }));
      fs.writeFileSync(
        projectFile,
        JSON.stringify({
          mcpServers: {
            docs: { enabled: false, exposure: 'direct' },
            local: { command: 'node', args: ['s.js'] },
          },
        }),
      );
      let c = await catalog(env);
      expect(c.connectors.find((x) => x.name === 'docs')).toMatchObject({
        scope: 'user',
        overridden: true,
        enabled: false,
        exposure: 'direct',
      });
      expect(c.connectors.find((x) => x.name === 'local')).toMatchObject({ scope: 'project' });

      // Turning it on drops only the override's enabled key; exposure stays overridden.
      c = await setConnectorEnabled(env, 'docs', 'user', true);
      expect(c.connectors.find((x) => x.name === 'docs')).toMatchObject({
        scope: 'user',
        overridden: true,
        enabled: true,
        exposure: 'direct',
      });
      expect(JSON.parse(fs.readFileSync(projectFile, 'utf8')).mcpServers.docs).toEqual({ exposure: 'direct' });

      // Clearing the override brings back the user-level settings.
      c = await clearConnectorOverride(env, 'docs');
      expect(c.connectors.find((x) => x.name === 'docs')).toMatchObject({
        overridden: false,
        enabled: true,
        exposure: 'codemode',
      });
      expect(JSON.parse(fs.readFileSync(projectFile, 'utf8')).mcpServers.docs).toBeUndefined();

      // A full project entry replaces the user-level server of the same name, without a duplicate row.
      fs.writeFileSync(projectFile, JSON.stringify({ mcpServers: { docs: { url: 'https://example.org/mcp' } } }));
      c = await catalog(env);
      const effective = c.connectors.filter((x) => x.name === 'docs');
      expect(effective).toHaveLength(1);
      expect(effective[0]).toMatchObject({
        scope: 'project',
        overridden: false,
        url: 'https://example.org/mcp',
      });

      c = await removeConnector(env, 'docs', 'project');
      expect(c.connectors.find((x) => x.name === 'docs')).toMatchObject({
        scope: 'user',
        overridden: false,
        url: 'https://example.com/mcp',
      });
    } finally {
      fs.writeFileSync(userFile, JSON.stringify({ mcpServers: {} }));
      fs.rmSync(projectFile, { force: true });
    }
  });

  it('filters MCP servers for a subagent and maps codemode exposure to deferred', async () => {
    const userFile = path.join(env.agentDir, 'mcp.json');
    fs.writeFileSync(
      userFile,
      JSON.stringify({
        mcpServers: {
          docs: { url: 'https://example.com/mcp', toolExposure: { search: 'codemode', keep: 'hidden' } },
          direct: { command: 'node', args: ['s.js'], exposure: 'direct' },
          off: { url: 'https://example.com/off', enabled: false },
        },
      }),
    );
    try {
      expect(mcpServerNames(env)).toEqual(['docs', 'direct', 'off']);
      expect(mcpServerNames(env, { enabledOnly: true })).toEqual(['docs', 'direct']);

      const only = subagentMcpConfig(env, ['docs']);
      expect(only.servers.map((s) => s.name)).toEqual(['docs']);
      expect(only.servers[0]!.config).toMatchObject({
        url: 'https://example.com/mcp',
        exposure: 'deferred',
        toolExposure: { search: 'deferred', keep: 'hidden' },
      });

      const all = subagentMcpConfig(env);
      expect(all.servers.map((s) => s.name)).toEqual(['docs', 'direct', 'off']);
      expect(all.servers.find((s) => s.name === 'direct')!.config.exposure).toBe('direct');
    } finally {
      fs.writeFileSync(userFile, JSON.stringify({ mcpServers: {} }));
    }
  });

  it('loads only Chat-enabled MCP servers in Chat and exposes their tools directly', () => {
    const file = path.join(env.agentDir, 'mcp.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          docs: {
            url: 'https://example.com/mcp',
            chatAvailable: true,
            exposure: 'codemode',
            toolExposure: { search: 'codemode', secret: 'hidden' },
          },
          off: { url: 'https://example.com/off' },
          hidden: { url: 'https://example.com/hidden', chatAvailable: true, exposure: 'hidden' },
          disabled: { url: 'https://example.com/disabled', chatAvailable: true, enabled: false },
        },
      }),
    );
    try {
      const access = chatMcpAccess({ ...env, project: null, projectTrusted: false });
      expect(access.servers).toEqual(['docs']);
      expect(access.config.servers.map((s) => s.name)).toEqual(['docs']);
      expect(access.config.servers[0].config).toMatchObject({
        url: 'https://example.com/mcp',
        exposure: 'direct',
        toolExposure: { search: 'direct', secret: 'hidden' },
      });
      expect(access.toolAllowlist).toEqual([
        'mcp__docs__*',
        'list_mcp_resources',
        'list_mcp_resource_templates',
        'read_mcp_resource',
      ]);
      expect(access.allowsTool('mcp__docs__search')).toBe(true);
      expect(access.allowsTool('mcp__off__search')).toBe(false);
      expect(access.allowsTool('list_mcp_resources')).toBe(true);
      expect(access.allowsTool('write')).toBe(false);
    } finally {
      fs.writeFileSync(file, JSON.stringify({ mcpServers: {} }));
    }
  });
});

describe('customize plugin resources', () => {
  it('switches one file of a package off and on through filters on its settings entry', async () => {
    const pkg = path.join(root, 'pkg');
    fs.mkdirSync(path.join(pkg, 'extensions'), { recursive: true });
    fs.writeFileSync(
      path.join(pkg, 'package.json'),
      JSON.stringify({ name: 'pkg', pi: { extensions: ['./extensions'] } }),
    );
    fs.writeFileSync(path.join(pkg, 'extensions', 'a.js'), 'export default () => {};\n');
    fs.writeFileSync(path.join(pkg, 'extensions', 'b.js'), 'export default () => {};\n');
    const settings = path.join(env.agentDir, 'settings.json');
    const saved = fs.existsSync(settings) ? JSON.parse(fs.readFileSync(settings, 'utf8')) : {};
    fs.writeFileSync(settings, JSON.stringify({ ...saved, packages: [pkg] }));

    const state = async () => (await pluginResources(env, pkg, 'user')).map((r) => [r.name, r.enabled]);
    expect(await state()).toEqual([
      ['extensions/a.js', true],
      ['extensions/b.js', true],
    ]);
    const [a] = await pluginResources(env, pkg, 'user');

    await setPluginResource(env, pkg, 'user', a, false);
    expect(await state()).toEqual([
      ['extensions/a.js', false],
      ['extensions/b.js', true],
    ]);
    expect(JSON.parse(fs.readFileSync(settings, 'utf8')).packages).toEqual([
      { source: pkg, extensions: ['-extensions/a.js'] },
    ]);

    await setPluginResource(env, pkg, 'user', a, true);
    expect(await state()).toEqual([
      ['extensions/a.js', true],
      ['extensions/b.js', true],
    ]);
    expect(JSON.parse(fs.readFileSync(settings, 'utf8')).packages).toEqual([pkg]);
  });
});

describe('customize package healing', () => {
  const source = 'git:github.com/acme/skills';
  const clone = () => path.join(env.agentDir, 'git', 'github.com', 'acme', 'skills');
  const setup = (gitFiles: string[]) => {
    fs.mkdirSync(path.join(clone(), '.git'), { recursive: true });
    for (const name of gitFiles) fs.writeFileSync(path.join(clone(), '.git', name), '');
    fs.writeFileSync(path.join(clone(), 'README.md'), 'hi');
    fs.writeFileSync(path.join(env.agentDir, 'settings.json'), JSON.stringify({ packages: [source] }));
  };

  it('clears a clone whose .git lacks HEAD or config', () => {
    setup(['packed-refs']);
    healPackages(env);
    expect(fs.existsSync(clone())).toBe(false);
  });

  it('leaves a complete clone alone', () => {
    setup(['HEAD', 'config']);
    healPackages(env);
    expect(fs.existsSync(clone())).toBe(true);
  });
});

describe('customize skills from a git repository', () => {
  it('copies the skill folders in and leaves no clone behind', async () => {
    const repo = path.join(root, 'skill-repo');
    fs.mkdirSync(path.join(repo, 'skills', 'delta', 'rules'), { recursive: true });
    fs.writeFileSync(
      path.join(repo, 'skills', 'delta', 'SKILL.md'),
      '---\nname: delta\ndescription: Third skill\n---\nDo gamma.\n',
    );
    fs.writeFileSync(path.join(repo, 'skills', 'delta', 'rules', 'a.md'), 'rule');
    fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ devDependencies: { x: 'catalog:' } }));
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo });
    git('init', '-q');
    git('add', '-A');
    git('commit', '-q', '-m', 'init');
    const done = await installSkillRepo(env, repo, 'skills');
    expect(done.skills.some((s) => s.name === 'delta')).toBe(true);
    expect(fs.existsSync(path.join(env.agentDir, 'skills', 'delta', 'rules', 'a.md'))).toBe(true);
    await expect(installSkillRepo(env, repo, 'nothing-here')).rejects.toThrow(Error);
    const removed = await removeSkillRepo(env, repo);
    expect(removed.skills.some((s) => s.name === 'delta')).toBe(false);
    expect(fs.existsSync(path.join(env.agentDir, 'skills', 'delta'))).toBe(false);
    await expect(removeSkillRepo(env, repo)).rejects.toThrow(Error);
  });

  it('deletes a personal skill, and refuses one outside the skills folders', async () => {
    await createSkill(env, { name: 'epsilon', description: 'Temp', body: 'Do epsilon.', scope: 'user' });
    const file = path.join(env.agentDir, 'skills', 'epsilon', 'SKILL.md');
    const after = await deleteSkill(env, file);
    expect(after.skills.some((s) => s.name === 'epsilon')).toBe(false);
    expect(fs.existsSync(path.dirname(file))).toBe(false);
    const stray = path.join(root, 'elsewhere', 'SKILL.md');
    fs.mkdirSync(path.dirname(stray), { recursive: true });
    fs.writeFileSync(stray, 'x');
    await expect(deleteSkill(env, stray)).rejects.toThrow(Error);
    expect(fs.existsSync(stray)).toBe(true);
  });
});
