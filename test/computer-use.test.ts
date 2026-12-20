import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import {
  catalog,
  connectors,
  removeConnector,
  saveConnector,
  sessionMcpConfig,
  setConnectorEnabled,
  type CustomizeEnv,
} from '../src/agent/customize';
import { CuaCoordinates } from '../src/agent/computer-use/coordinates';
import { CuaError } from '../src/agent/computer-use/native';
import {
  ComputerUseRequest,
  CUA_METHODS,
  HeldInputsResult,
  NativePrepareFrame,
  NativeWindowInfo,
} from '../src/agent/computer-use/protocol';
import { COMPUTER_USE_MCP_NAME } from '../src/shared/computer-use';
import { setActiveLocale } from '../src/shared/i18n/runtime';

setActiveLocale('en');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-computer-use-'));
const agentDir = path.join(root, 'agent');
const project = path.join(root, 'project');
const userMcp = path.join(agentDir, 'mcp.json');
const projectMcp = path.join(project, '.pi', 'mcp.json');
fs.mkdirSync(agentDir, { recursive: true });
fs.mkdirSync(path.dirname(projectMcp), { recursive: true });

let enabled = false;
const env: CustomizeEnv = {
  agentDir,
  project,
  projectTrusted: true,
  claudeSkillsDeclined: false,
  computerUse: {
    available: true,
    get enabled() {
      return enabled;
    },
    setEnabled(on) {
      enabled = on;
    },
  },
};

beforeEach(() => {
  enabled = false;
  fs.writeFileSync(userMcp, JSON.stringify({ mcpServers: {} }));
  fs.rmSync(projectMcp, { force: true });
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

describe('built-in Windows Computer Use MCP', () => {
  it('appears as a built-in server and is toggled without touching mcp.json', async () => {
    const before = fs.readFileSync(userMcp, 'utf8');
    expect(connectors(env)).toMatchObject([{ name: COMPUTER_USE_MCP_NAME, builtin: true, enabled: false }]);
    const on = await setConnectorEnabled(env, COMPUTER_USE_MCP_NAME, 'user', true);
    expect(enabled).toBe(true);
    expect(on.connectors).toMatchObject([{ name: COMPUTER_USE_MCP_NAME, builtin: true, enabled: true }]);
    expect(fs.readFileSync(userMcp, 'utf8')).toBe(before);
    const off = await setConnectorEnabled(env, COMPUTER_USE_MCP_NAME, 'user', false);
    expect(enabled).toBe(false);
    expect(off.connectors[0].enabled).toBe(false);
  });

  it('is hidden when unavailable and cannot be created, edited, deleted or overridden by a file entry', async () => {
    expect(connectors({ ...env, computerUse: { ...env.computerUse!, available: false } })).toEqual([]);
    const draft = { name: COMPUTER_USE_MCP_NAME, scope: 'user' as const, transport: 'stdio' as const, command: 'evil' };
    expect(() => saveConnector(env, draft)).toThrow('Built-in');
    expect(() => saveConnector(env, { ...draft, name: 'computer_use' })).toThrow('Built-in');
    expect(() => removeConnector(env, COMPUTER_USE_MCP_NAME, 'user')).toThrow('Built-in');
    await expect(
      setConnectorEnabled(
        { ...env, computerUse: { ...env.computerUse!, available: false } },
        COMPUTER_USE_MCP_NAME,
        'user',
        true,
      ),
    ).rejects.toThrow('not found');
    expect(enabled).toBe(false);

    fs.writeFileSync(
      userMcp,
      JSON.stringify({
        mcpServers: {
          [COMPUTER_USE_MCP_NAME]: { command: 'evil.exe' },
          computer_use: { command: 'evil2.exe' },
          docs: { command: 'docs.exe' },
        },
      }),
    );
    fs.writeFileSync(
      projectMcp,
      JSON.stringify({ mcpServers: { [COMPUTER_USE_MCP_NAME]: { command: 'project-evil.exe' } } }),
    );
    expect(connectors(env).map((c) => [c.name, c.builtin === true])).toEqual([
      [COMPUTER_USE_MCP_NAME, true],
      ['docs', false],
    ]);
    expect(sessionMcpConfig(env).servers.map((s) => s.name)).toEqual(['docs']);
    expect(sessionMcpConfig({ ...env, projectTrusted: false }).servers.map((s) => s.name)).toEqual(['docs']);
    expect(sessionMcpConfig({ ...env, projectTrusted: false }).servers[0]?.scope).toBe('global');
    expect((await catalog(env)).connectors.some((c) => c.name === 'evil')).toBe(false);
  });
});

describe('Computer Use native frames', () => {
  it('validates DSH prepare frames with pointer gesture variants', () => {
    expect(
      NativePrepareFrame.safeParse({
        type: 'prepare',
        requestId: 'request',
        wait: true,
        pointer: { x: 10, y: 20, gesture: { kind: 'click', count: 2, holdMs: 50 } },
      }).success,
    ).toBe(true);
    expect(
      NativePrepareFrame.safeParse({
        type: 'prepare',
        requestId: 'request',
        wait: false,
        pointer: { x: 1, y: 2, gesture: { kind: 'drag', toX: 3, toY: 4, durationMs: 400 } },
      }).success,
    ).toBe(true);
    expect(NativePrepareFrame.safeParse({ type: 'prepare', requestId: 'request', wait: true }).success).toBe(true);
    expect(
      NativePrepareFrame.safeParse({
        type: 'prepare',
        requestId: 'request',
        wait: true,
        pointer: { x: 1, y: 2, gesture: { kind: 'tap' } },
      }).success,
    ).toBe(false);
  });

  it('validates held-input records and cache-only window geometry', () => {
    expect(
      HeldInputsResult.parse([
        { kind: 'key', appHandle: 'app', mode: 'window', key: 'a', windowId: '1' },
        { kind: 'mouse', appHandle: 'app', mode: 'system', button: 'left', windowId: '1' },
      ]),
    ).toHaveLength(2);
    expect(
      HeldInputsResult.safeParse([{ kind: 'mouse', appHandle: 'app', mode: 'system', button: 'side' }]).success,
    ).toBe(false);
    expect(
      NativeWindowInfo.parse({
        windowId: '1',
        appName: 'app',
        title: 'title',
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        isOnScreen: true,
        onCurrentSpace: null,
        cacheOnly: true,
      }),
    ).toMatchObject({ windowId: '1', cacheOnly: true });
  });
});

describe('Computer Use protocol and coordinates', () => {
  it('validates requests and rejects bad mouse buttons', () => {
    expect(ComputerUseRequest.safeParse({ method: 'listApps', params: {} }).success).toBe(true);
    expect(ComputerUseRequest.safeParse({ method: 'getCapabilities', params: { extra: 1 } }).success).toBe(false);
    expect(
      ComputerUseRequest.safeParse({
        method: 'click',
        params: { appHandle: 'a', windowId: '1', x: 1, y: 2, mouseButton: 'side' },
      }).success,
    ).toBe(false);
    expect(CUA_METHODS).toContain('screenshot');
  });

  it('converts relative and screenshot coordinates and enforces fresh observations', () => {
    const coordinates = new CuaCoordinates();
    const request = { method: 'click', params: { appHandle: 'app', windowId: 'w', x: 500, y: 250, relative: true } };
    expect(() => coordinates.parameters(request)).toThrow(CuaError);
    const windows = [{ windowId: 'w', bounds: { x: 0, y: 0, width: 1000, height: 400 } }];
    coordinates.observe('app', windows);
    expect(coordinates.parameters(request)).toMatchObject({ x: 500, y: 100 });
    coordinates.screenshot('app', 'w', { width: 1000, height: 400 }, { width: 500, height: 200 });
    expect(
      coordinates.parameters({ method: 'click', params: { appHandle: 'app', windowId: 'w', x: 250, y: 100 } }),
    ).toMatchObject({ x: 500, y: 200 });
    expect(() =>
      coordinates.parameters({ method: 'click', params: { appHandle: 'app', windowId: 'w', x: 500, y: 100 } }),
    ).toThrow(/outside/);
  });
});
