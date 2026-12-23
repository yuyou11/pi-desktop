#!/usr/bin/env node
// Run `make dev` / `make demo` against their own Electron profile and app-data folder.
// The app is named "Pi-studio" in every build, so without this an unpackaged run shares the
// installed app's profile: the single-instance lock kills it and both write the same sessions.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV_DESKTOP_PREFIX = 'pi-studio-development';

const MODES = ['dev', 'demo', 'preview'];
const mode = process.argv[2];
if (!MODES.includes(mode)) {
  console.error(`usage: node scripts/isolated-app.mjs <${MODES.join('|')}>`);
  process.exit(2);
}

/**
 * On Wayland a window's taskbar icon is looked up by app id in a .desktop file, not taken
 * from BrowserWindow's icon option. A source run would inherit the installed release's
 * (possibly older) icon. Give source runs their own hidden entry pointing at this checkout's
 * current icon. The icon files and the app id are content-addressed, so a redesigned icon
 * is not hidden by a desktop or icon-theme cache entry for the previous one.
 */
function prepareLinuxDesktopEntry() {
  if (process.platform !== 'linux') return undefined;
  const iconDir = path.join(ROOT, 'build', 'icons');
  if (!fs.existsSync(iconDir)) return undefined;
  const icons = fs
    .readdirSync(iconDir)
    .filter((name) => /^\d+x\d+\.png$/.test(name))
    .sort();
  if (!icons.length) return undefined;
  const digest = createHash('sha256');
  const images = icons.map((name) => {
    const bytes = fs.readFileSync(path.join(iconDir, name));
    digest.update(name).update(bytes);
    return { size: name.slice(0, name.indexOf('x')), bytes };
  });
  const devId = `${DEV_DESKTOP_PREFIX}-${digest.digest('hex').slice(0, 8)}`;
  const dataHome = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  const applications = path.join(dataHome, 'applications');
  const file = path.join(applications, `${devId}.desktop`);
  for (const { size, bytes } of images) {
    const dir = path.join(dataHome, 'icons', 'hicolor', `${size}x${size}`, 'apps');
    const target = path.join(dir, `${devId}.png`);
    if (!fs.existsSync(target)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, bytes);
    }
  }
  const entry = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Pi-studio (development)',
    `Exec=/usr/bin/env node ${JSON.stringify(path.join(ROOT, 'scripts', 'isolated-app.mjs'))} preview`,
    `Path=${ROOT}`,
    `Icon=${devId}`,
    'Terminal=false',
    'NoDisplay=true',
    'StartupNotify=false',
    '',
  ].join('\n');
  if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== entry) {
    fs.mkdirSync(applications, { recursive: true });
    fs.writeFileSync(file, entry);
    // KDE finds a window's desktop entry through KSycoca.
    spawnSync('kbuildsycoca6', ['--noincremental'], {
      stdio: 'ignore',
      timeout: 5_000,
      env: { ...process.env, QT_QPA_PLATFORM: 'offscreen' },
    });
  }
  return `${devId}.desktop`;
}

// PI_DESKTOP_HOME wins, so `PI_DESKTOP_HOME=~/.pi-desktop node scripts/isolated-app.mjs dev`
// can still use the real sessions; the profile stays under that folder either way.
// `preview` (`npm start`) reads the real default app data but keeps its own Electron profile,
// so a hidden preview or the installed app never holds its single-instance lock.
const configured = process.env.PI_DESKTOP_HOME?.trim();
const home = configured
  ? path.resolve(configured === '~' ? os.homedir() : configured.replace(/^~(?=[\\/])/, os.homedir()))
  : path.join(os.homedir(), mode === 'preview' ? '.pi-desktop' : `.pi-desktop-${mode}`);
const userData = path.join(home, mode === 'preview' ? 'electron-preview' : 'electron');
const isDemo = mode === 'demo';
const isPreview = isDemo || mode === 'preview';
// electron-vite forwards everything after `--` to Electron; the app reads `--demo` itself.
// `make demo` builds first, so preview does not build a second time.
const bin = path.join(
  path.dirname(createRequire(import.meta.url).resolve('electron-vite/package.json')),
  'bin/electron-vite.js',
);
const args = [
  bin,
  isPreview ? 'preview' : 'dev',
  ...(isDemo ? ['--skipBuild'] : []),
  '--',
  ...(isDemo ? ['--demo'] : []),
  `--user-data-dir=${userData}`,
];

console.log(`[isolated] ${mode}: ${home}\n[isolated] profile: ${userData}`);
const devDesktop = prepareLinuxDesktopEntry();
const child = spawn(process.execPath, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    PI_DESKTOP_HOME: home,
    ...(devDesktop ? { PI_DEV_DESKTOP_NAME: devDesktop } : {}),
  },
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
