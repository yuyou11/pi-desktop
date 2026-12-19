// Artifact preview windows and thumbnails: sandboxed HTML the model wrote, rendered
// either from local data or from a connected remote host's synced copy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserWindow, shell } from 'electron';
import { tr } from '@shared/i18n/runtime';
import type { RemoteActive } from '@shared/remote';
import type { RemoteClient } from '../agent/remote/client';
import {
  ARTIFACT_ENTRY,
  ARTIFACT_ID_PATTERN,
  ARTIFACT_SITE_DIR,
  ARTIFACT_THUMBNAIL,
  artifactThumbnailName,
} from '@shared/artifacts';
import { appArtifactsDir, appRemoteArtifactsDir } from '../agent/app-paths';
import { ArtifactService } from '../agent/artifacts';
import { resolveInside } from '../agent/files';
import { ObjectStorage } from '../agent/storage';

export interface ArtifactWindowHost {
  icon?: string;
  dataDir(): string;
  remote(): { info: RemoteActive; client: RemoteClient } | null;
}

export class ArtifactWindows {
  private readonly windows = new Map<string, BrowserWindow>();
  /** One screenshot at a time: each one is a whole hidden page, and a grid of cards asks for many at once. */
  private thumbnailQueue: Promise<unknown> = Promise.resolve();
  private readonly thumbnailRuns = new Map<string, Promise<string | null>>();

  constructor(private readonly host: ArtifactWindowHost) {}

  /**
   * An artifact is arbitrary HTML the model wrote, so it opens in a plain sandboxed window: no preload (nothing of
   * this app is reachable from it), no Node, and it may only show its own files. Links to the web open in the browser.
   */
  async open(id: string) {
    if (!ARTIFACT_ID_PATTERN.test(id)) return;
    const { root } = await this.folder(id);
    const dir = path.join(root, ARTIFACT_SITE_DIR);
    const entry = path.join(dir, ARTIFACT_ENTRY);
    if (!fs.existsSync(entry)) throw new Error(tr('remote.artifact.none'));
    const existing = this.windows.get(root);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      void existing.loadFile(entry);
      return;
    }
    const w = new BrowserWindow({
      icon: this.host.icon,
      width: 1100,
      height: 780,
      minWidth: 360,
      minHeight: 280,
      title: tr('app.artifact'),
      backgroundColor: '#ffffff',
      autoHideMenuBar: true,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: 'artifact-preview' },
    });
    const inside = (url: string) => {
      try {
        const target = fileURLToPath(url);
        return target === dir || target.startsWith(dir + path.sep);
      } catch {
        return false;
      }
    };
    w.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    w.webContents.on('will-navigate', (e, url) => {
      if (inside(url)) return;
      e.preventDefault();
      if (/^https?:/.test(url)) void shell.openExternal(url);
    });
    // Only the font list (settings font picker) is ever granted.
    w.webContents.session.setPermissionRequestHandler((_wc, permission, allow) =>
      allow((permission as string) === 'local-fonts'),
    );
    w.webContents.on('page-title-updated', (_e, title) => {
      if (title.trim()) w.setTitle(title);
    });
    void w.loadFile(entry);
    w.once('ready-to-show', () => w.show());
    w.on('closed', () => this.windows.delete(root));
    this.windows.set(root, w);
  }

  /**
   * Where an artifact's files are on this machine, and which version they are. A remote host's artifact is
   * fetched into a folder of its own first, so the preview window and the thumbnail work the same for both.
   */
  async folder(id: string): Promise<{ root: string; version: number }> {
    const remote = this.host.remote();
    if (!remote) {
      const { dataDir } = this.host;
      const meta = new ArtifactService(dataDir(), new ObjectStorage(dataDir())).find(id);
      return { root: path.join(appArtifactsDir(dataDir()), id), version: meta?.version ?? 0 };
    }
    const root = path.join(appRemoteArtifactsDir(this.host.dataDir()), remote.info.id, id);
    const versionFile = path.join(root, '.version');
    let have = -1;
    try {
      have = Number(fs.readFileSync(versionFile, 'utf8'));
    } catch {
      // Never fetched.
    }
    if (!fs.existsSync(path.join(root, ARTIFACT_SITE_DIR, ARTIFACT_ENTRY))) have = -1;
    const site = await remote.client.call('artifacts:site', id, have);
    if (!site) throw new Error(tr('remote.artifact.none'));
    if (site.files) {
      const dir = path.join(root, ARTIFACT_SITE_DIR);
      fs.rmSync(dir, { recursive: true, force: true });
      for (const file of site.files) {
        const target = resolveInside(dir, file.rel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(file.data, 'base64'));
      }
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(versionFile, String(site.version));
    }
    return { root, version: site.version };
  }

  /** The artifact's page rendered offscreen once per version and kept as a small JPEG next to it. */
  async thumbnail(id: string): Promise<string | null> {
    if (!ARTIFACT_ID_PATTERN.test(id)) return null;
    try {
      const { root, version } = await this.folder(id);
      return version ? await this.renderThumbnail(root, version) : null;
    } catch {
      return null;
    }
  }

  private renderThumbnail(root: string, version: number): Promise<string | null> {
    const file = path.join(root, artifactThumbnailName(version));
    const asUrl = (buf: Buffer) => `data:image/jpeg;base64,${buf.toString('base64')}`;
    try {
      return Promise.resolve(asUrl(fs.readFileSync(file)));
    } catch {
      // Not captured yet.
    }
    const key = `${root}:${version}`;
    const running = this.thumbnailRuns.get(key);
    if (running) return running;
    const run = this.thumbnailQueue.then(async () => {
      const entry = path.join(root, ARTIFACT_SITE_DIR, ARTIFACT_ENTRY);
      const { width, height, scaledWidth, quality, settleMs, timeoutMs } = ARTIFACT_THUMBNAIL;
      const w = new BrowserWindow({
        icon: this.host.icon,
        width,
        height,
        show: false,
        backgroundColor: '#ffffff',
        webPreferences: {
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          partition: 'artifact-preview',
          backgroundThrottling: false,
        },
      });
      try {
        w.webContents.setAudioMuted(true);
        w.webContents.session.setPermissionRequestHandler((_wc, _permission, deny) => deny(false));
        w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        await Promise.race([
          w.loadFile(entry).then(() => new Promise((r) => setTimeout(r, settleMs))),
          new Promise((_, reject) => setTimeout(() => reject(new Error('thumbnail timed out')), timeoutMs)),
        ]);
        const image = (await w.webContents.capturePage()).resize({ width: scaledWidth, quality: 'good' });
        const jpeg = image.toJPEG(quality);
        // Older versions' shots are of no use any more.
        for (const old of fs.readdirSync(path.dirname(file)))
          if (/^thumbnail-\d+\.jpg$/.test(old)) fs.rmSync(path.join(path.dirname(file), old), { force: true });
        fs.writeFileSync(file, jpeg);
        return asUrl(jpeg);
      } catch (err) {
        console.error('[main] artifact thumbnail failed:', err);
        return null;
      } finally {
        if (!w.isDestroyed()) w.destroy();
        this.thumbnailRuns.delete(key);
      }
    });
    this.thumbnailQueue = run;
    this.thumbnailRuns.set(key, run);
    return run;
  }
}
