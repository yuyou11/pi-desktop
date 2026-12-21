/**
 * Lifecycle of the user's OpenAI-compatible local speech service.
 *
 * Commands are provided by the user in Settings → Local models. The app starts
 * the service before a custom-service recording (waiting until its transcription
 * endpoint answers) and stops it when the recording ends or the host exits.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { homedir } from 'node:os';
import {
  isCustomSpeechConfigured,
  normalizeCustomSpeechConfig,
  type CustomSpeechConfig,
} from '@shared/local-models';
import { CustomOpenAiEngine } from './engines/custom-openai';

const READY_TIMEOUT_MS = 120_000;
const READY_INTERVAL_MS = 500;
const STOP_TIMEOUT_MS = 10_000;
const PROBE_SAMPLES = 8000;
const KILL_GRACE_MS = 1500;

interface ActiveService {
  config: CustomSpeechConfig;
  child: ChildProcess | null;
  stderr: () => string;
}

function sameConfig(a: CustomSpeechConfig, b: CustomSpeechConfig): boolean {
  return (
    a.baseUrl === b.baseUrl &&
    a.model === b.model &&
    a.apiKey === b.apiKey &&
    a.startCommand === b.startCommand &&
    a.stopCommand === b.stopCommand
  );
}

function shellOptions() {
  return {
    shell: true,
    cwd: homedir(),
    env: process.env,
    windowsHide: true,
    detached: process.platform !== 'win32',
  } as const;
}

function killTree(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

function runShell(command: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, { ...shellOptions(), stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000);
    });
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(stderr);
    };
    const timer = setTimeout(() => {
      killTree(child, 'SIGTERM');
      setTimeout(() => killTree(child, 'SIGKILL'), KILL_GRACE_MS).unref?.();
      finish(new Error(`command timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    child.on('error', (err) => finish(err));
    child.on('exit', (code, signal) => {
      if (code === 0 || signal === 'SIGTERM') finish();
      else finish(new Error(stderr.trim() || `command exited with code ${code ?? signal ?? 'unknown'}`));
    });
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CustomSpeechService {
  private active: ActiveService | null = null;

  constructor(private readonly log: (message: string) => void = () => {}) {}

  /** Ensure the configured service is running when a custom-service recording starts. */
  async prepare(configInput: CustomSpeechConfig): Promise<void> {
    const config = normalizeCustomSpeechConfig(configInput);
    if (!isCustomSpeechConfigured(config)) {
      throw new Error('Configure the local OpenAI-compatible service URL and model first');
    }
    if (this.active && sameConfig(this.active.config, config)) return;
    if (this.active) await this.stop();
    let child: ChildProcess | null = null;
    let stderr = '';
    if (config.startCommand) {
      child = spawn(config.startCommand, { ...shellOptions(), stdio: ['ignore', 'ignore', 'pipe'] });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-2000);
      });
      child.on('error', (err) => {
        stderr = `${stderr}\n${err.message}`.trim();
      });
    }
    const active: ActiveService = { config, child, stderr: () => stderr };
    this.active = active;
    if (!config.startCommand) return;
    try {
      await this.waitUntilReady(active);
    } catch (err) {
      await this.stop();
      throw err;
    }
  }

  private async waitUntilReady(active: ActiveService): Promise<void> {
    const { config, child } = active;
    const engine = new CustomOpenAiEngine(config);
    const probe = new Float32Array(PROBE_SAMPLES);
    const deadline = Date.now() + READY_TIMEOUT_MS;
    let lastError = 'no response';
    while (Date.now() < deadline) {
      if (child && child.exitCode !== null && child.exitCode !== 0) {
        const detail = active.stderr().trim();
        throw new Error(
          `Local speech service start command exited with code ${child.exitCode}${detail ? `: ${detail}` : ''}`,
        );
      }
      try {
        await engine.transcribe(probe);
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
      await wait(READY_INTERVAL_MS);
    }
    throw new Error(`Local speech service did not become ready within ${READY_TIMEOUT_MS / 1000}s: ${lastError}`);
  }

  /** Stop the service started for the current recording (best effort). */
  async stop(): Promise<void> {
    const active = this.active;
    this.active = null;
    if (!active) return;
    const { config, child } = active;
    if (config.stopCommand) {
      try {
        await runShell(config.stopCommand, STOP_TIMEOUT_MS);
      } catch (err) {
        this.log(`custom speech stop command failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (child && child.exitCode === null) {
      killTree(child, 'SIGTERM');
      setTimeout(() => {
        if (child.exitCode === null) killTree(child, 'SIGKILL');
      }, KILL_GRACE_MS).unref?.();
    }
  }
}
