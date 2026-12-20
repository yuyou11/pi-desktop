/**
 * Registers Windows Computer Use as a built-in MCP server for one pi session.
 * The registration exists only while the app setting is enabled and the host is Windows;
 * it is never written to pi's mcp.json and has no editable configuration in the UI.
 */
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { COMPUTER_USE_MCP_NAME } from '@shared/computer-use';
import { tr } from '@shared/i18n/runtime';

export const COMPUTER_USE_HELPER_EXE = 'dsh-cua-windows.exe';
/** The DSH animator that draws the operated window's border and pointer feedback. */
export const COMPUTER_USE_ANIMATOR_EXE = 'dsh-cua-animator.exe';

function locateBundledExecutable(executable: string, override: string | undefined): string | null {
  if (process.platform !== 'win32') return null;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    override?.trim(),
    // Packaged layout: resources/computer-use/win-x64.
    process.resourcesPath ? join(process.resourcesPath, 'computer-use', 'win-x64', executable) : undefined,
    resolve(process.cwd(), 'vendor', 'computer-use', 'win-x64', executable),
    resolve(here, '../../vendor/computer-use/win-x64', executable),
    resolve(here, '../../../vendor/computer-use/win-x64', executable),
    // Packaged layout: resources/app/out/main/agent.mjs -> resources/computer-use/win-x64.
    resolve(here, '../../../computer-use/win-x64', executable),
  ];
  return candidates.find((candidate): candidate is string => !!candidate && existsSync(candidate)) ?? null;
}

/** Locate the bundled x64 Windows helper in a source checkout or an installed package. */
export function locateComputerUseHelper(): string | null {
  return locateBundledExecutable(COMPUTER_USE_HELPER_EXE, process.env.PIDESK_CUA_HELPER);
}

/** Locate the bundled Windows animator; animation is optional and this returns null when it is absent. */
export function locateComputerUseAnimator(): string | null {
  return locateBundledExecutable(COMPUTER_USE_ANIMATOR_EXE, process.env.PIDESK_CUA_ANIMATOR);
}

/** The separately bundled stdio server entry produced by electron-vite. */
export function computerUseServerEntry(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, 'computer-use-server.mjs'),
    resolve(here, '../computer-use-server.mjs'),
    resolve(here, '../../out/main/computer-use-server.mjs'),
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error('The built-in Computer Use MCP server entry is missing; rebuild the application.');
  return found;
}

/**
 * @param options.enabled Read fresh for each session; changes apply when a new session starts.
 */
export function createComputerUseMcpExtension(options: { enabled: () => boolean }): ExtensionFactory {
  return (pi) => {
    if (process.platform !== 'win32' || !options.enabled()) return;
    const helper = locateComputerUseHelper();
    if (!helper) throw new Error('The built-in Computer Use helper is missing; reinstall or rebuild the application.');
    const animator = locateComputerUseAnimator();
    pi.registerMcpServer(COMPUTER_USE_MCP_NAME, {
      command: process.execPath,
      args: [computerUseServerEntry()],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        PIDESK_CUA_HELPER: helper,
        ...(animator ? { PIDESK_CUA_ANIMATOR: animator } : {}),
      },
      exposure: 'direct',
      timeout: 120,
      description: tr('ag.computerUse.description'),
    });
  };
}
