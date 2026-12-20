/**
 * Backend of the Customize page: skills, connectors and plugins, mapped
 * onto pi. Skills are pi skills (SKILL.md folders), connectors are MCP servers
 * (`mcp.json`), plugins are pi packages (`packages` in settings.json). Everything is read
 * and written in pi's own files, so the CLI and the desktop always agree.
 */
import { tr } from '@shared/i18n/runtime';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import spawn from 'cross-spawn';
import {
  DefaultPackageManager,
  DefaultResourceLoader,
  parseFrontmatter,
  SettingsManager,
  type LoadedMcpConfig,
} from '@earendil-works/pi-coding-agent';
import { mcpNamespace, validateMcpServerConfig } from '@earendil-works/pi-mcp';
import { DEFAULT_MCP_EXPOSURE, MCP_EXPOSURES, MCP_PROTOCOLS } from '@shared/protocol';
import { PLUGIN_RESOURCE_KINDS } from '@shared/protocol';
import { COMPUTER_USE_MCP_NAME, isBuiltinMcpName } from '@shared/computer-use';
import type {
  ConnectorDraft,
  ConnectorInfo,
  ConnectorTool,
  CustomizeCatalog,
  CustomizeScope,
  McpExposure,
  McpProtocol,
  PluginInfo,
  PluginResource,
  PluginResourceKind,
  PromptDraft,
  PromptInfo,
  SkillDraft,
  SkillInfo,
} from '@shared/protocol';

type PackageEntry = { source: string } & Partial<Record<PluginResourceKind, string[]>> & { autoload?: boolean };

export interface CustomizeEnv {
  agentDir: string;
  /** The selected project, if any. Project-level entries live in `<project>/.pi`. */
  project: string | null;
  /** Project settings and resources are only honoured for trusted projects. */
  projectTrusted: boolean;
  /** The user declined the offer to import Claude Code's skills. */
  claudeSkillsDeclined: boolean;
  /** Tools currently offered by a server in connected sessions (or the last tools Pi Desktop saved). */
  mcpTools?: (server: string) => ConnectorTool[];
  /** Pi Desktop's own Windows Computer Use MCP server. It is not stored in mcp.json. */
  computerUse?: {
    available: boolean;
    readonly enabled: boolean;
    setEnabled: (enabled: boolean) => void;
  };
}

/** Same home folder pi uses to find `~/.agents/skills`. */
const homeDir = () => process.env.HOME || os.homedir();
const agentsSkillsDir = () => path.join(homeDir(), '.agents', 'skills');
const claudeSkillsDir = () =>
  path.join(process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(homeDir(), '.claude'), 'skills');

const NAME = /^[a-z0-9][a-z0-9_-]*$/i;
const userSettings = (env: CustomizeEnv) => path.join(env.agentDir, 'settings.json');
const projectSettings = (env: CustomizeEnv) => (env.project ? path.join(env.project, '.pi', 'settings.json') : null);
const mcpFile = (env: CustomizeEnv, scope: 'user' | 'project') => {
  if (scope === 'user') return path.join(env.agentDir, 'mcp.json');
  if (!env.project) throw new Error(tr('ag.needProject'));
  return path.join(env.project, '.pi', 'mcp.json');
};

function readJson(file: string): Record<string, any> {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function writeJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

// ------------------------------------------------------------ skills

/** Skills that are switched off are not loaded at all, so they are read from the `-path` entries. */
function disabledSkillFiles(settingsFile: string | null, baseDir: string): string[] {
  if (!settingsFile) return [];
  const list = readJson(settingsFile).skills;
  if (!Array.isArray(list)) return [];
  return list
    .filter((e): e is string => typeof e === 'string' && e.startsWith('-'))
    .map((e) => e.slice(1))
    .map((p) => (path.isAbsolute(p) ? p : path.resolve(baseDir, p)));
}

function describeSkillFile(file: string): { name: string; description: string; manualOnly: boolean } | null {
  try {
    const { frontmatter: fm } = parseFrontmatter<Record<string, unknown>>(fs.readFileSync(file, 'utf8'));
    const base =
      path.basename(file).toLowerCase() === 'skill.md'
        ? path.basename(path.dirname(file))
        : path.basename(file, path.extname(file));
    return {
      name: String(fm.name ?? base),
      description: String(fm.description ?? ''),
      manualOnly: fm['disable-model-invocation'] === true,
    };
  } catch {
    return null;
  }
}

/** Resources that came out of a package are `package`, whatever scope installed the package. */
const scopeOf = (info: { scope?: string; origin?: string }): CustomizeScope =>
  info.origin === 'package' ? 'package' : info.scope === 'project' ? 'project' : 'user';
const norm = (p: string) => path.resolve(p).toLowerCase();

async function loadResources(env: CustomizeEnv) {
  const cwd = env.project ?? env.agentDir;
  const settingsManager = SettingsManager.create(cwd, env.agentDir, { projectTrusted: env.projectTrusted });
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir: env.agentDir,
    settingsManager,
    noExtensions: true,
    noThemes: true,
    noContextFiles: true,
  });
  await loader.reload();
  return { loader, settingsManager };
}

function collectSkills(env: CustomizeEnv, loaded: ReturnType<DefaultResourceLoader['getSkills']>): SkillInfo[] {
  const out: SkillInfo[] = loaded.skills.map((s) => ({
    name: s.name,
    description: s.description,
    file: s.filePath,
    scope: scopeOf(s.sourceInfo),
    origin: s.sourceInfo.origin === 'package' ? s.sourceInfo.source : path.dirname(path.dirname(s.filePath)),
    disabled: false,
    manualOnly: s.disableModelInvocation,
  }));
  const seen = new Set(out.map((s) => norm(s.file)));
  const off: [string, CustomizeScope][] = [
    ...disabledSkillFiles(userSettings(env), env.agentDir).map((f): [string, CustomizeScope] => [f, 'user']),
    ...disabledSkillFiles(
      env.projectTrusted ? projectSettings(env) : null,
      env.project ? path.join(env.project, '.pi') : '',
    ).map((f): [string, CustomizeScope] => [f, 'project']),
  ];
  for (const [given, scope] of off) {
    const file = fs.existsSync(given) && fs.statSync(given).isDirectory() ? path.join(given, 'SKILL.md') : given;
    if (seen.has(norm(file)) || !fs.existsSync(file)) continue;
    const info = describeSkillFile(file);
    if (!info) continue;
    seen.add(norm(file));
    out.push({ ...info, file, scope, origin: path.dirname(path.dirname(file)), disabled: true });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The settings file and base folder that own a skill's on/off switch. */
function skillSwitchTarget(env: CustomizeEnv, file: string) {
  const inside = (root: string | null) =>
    !!root && (norm(file) === norm(root) || norm(file).startsWith(`${norm(root)}${path.sep}`));
  if (inside(env.project) && projectSettings(env)) return projectSettings(env)!;
  return userSettings(env);
}

export async function setSkillDisabled(env: CustomizeEnv, file: string, disabled: boolean) {
  const target = skillSwitchTarget(env, file);
  const settings = readJson(target);
  const list: string[] = Array.isArray(settings.skills)
    ? settings.skills.filter((e: unknown) => typeof e === 'string')
    : [];
  const base = target === userSettings(env) ? env.agentDir : path.join(env.project!, '.pi');
  const same = (entry: string) => entry.startsWith('-') && norm(path.resolve(base, entry.slice(1))) === norm(file);
  const next = list.filter((e) => !same(e));
  if (disabled) next.push(`-${file}`);
  if (next.length) settings.skills = next;
  else delete settings.skills;
  writeJson(target, settings);
  return catalog(env);
}

export async function createSkill(env: CustomizeEnv, draft: SkillDraft) {
  const name = draft.name.trim();
  const description = draft.description.trim().replace(/\s+/g, ' ');
  const body = draft.body.trim();
  if (!NAME.test(name)) throw new Error(tr('ag.nameRule'));
  if (!description) throw new Error(tr('ag.skillNeedDescription'));
  if (!body) throw new Error(tr('ag.skillNeedBody'));
  if (draft.scope === 'project' && !env.project) throw new Error(tr('ag.needProjectShort'));
  const root =
    draft.home === 'agents'
      ? draft.scope === 'project'
        ? path.join(env.project!, '.agents', 'skills')
        : agentsSkillsDir()
      : draft.scope === 'project'
        ? path.join(env.project!, '.pi', 'skills')
        : path.join(env.agentDir, 'skills');
  const dir = path.join(root, name);
  if (fs.existsSync(dir)) throw new Error(tr('ag.skillExists', { name }));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${JSON.stringify(name)}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`,
    'utf8',
  );
  return catalog(env);
}

/** Prompt files the user may change: the ones directly in pi's prompts folder or the project's `.pi/prompts`. */
function promptDirs(env: CustomizeEnv) {
  return {
    user: path.join(env.agentDir, 'prompts'),
    project: env.project ? path.join(env.project, '.pi', 'prompts') : null,
  };
}
function ownPromptFile(env: CustomizeEnv, file: string) {
  const dirs = promptDirs(env);
  const here = norm(path.dirname(file));
  if (!/\.md$/i.test(file) || ![dirs.user, dirs.project].some((d) => d && norm(d) === here))
    throw new Error(tr('ag.promptNotOwn'));
}

/** Creates a command, or with `draft.file` rewrites that one (renaming the file when the name changed). */
export async function createPrompt(env: CustomizeEnv, draft: PromptDraft) {
  const name = draft.name.trim();
  const description = draft.description.trim().replace(/\s+/g, ' ');
  const body = draft.body.trim();
  if (!NAME.test(name)) throw new Error(tr('ag.nameRule'));
  if (!body) throw new Error(tr('ag.promptNeedBody'));
  if (draft.file) ownPromptFile(env, draft.file);
  else if (draft.scope === 'project' && !env.project) throw new Error(tr('ag.needProjectShort'));
  const dir = draft.file ? path.dirname(draft.file) : promptDirs(env)[draft.scope]!;
  const file = path.join(dir, `${name}.md`);
  if (norm(file) !== norm(draft.file ?? '') && fs.existsSync(file)) throw new Error(tr('ag.promptExists', { name }));
  fs.mkdirSync(dir, { recursive: true });
  const front = description ? `---\ndescription: ${JSON.stringify(description)}\n---\n\n` : '';
  fs.writeFileSync(file, `${front}${body}\n`, 'utf8');
  if (draft.file && norm(file) !== norm(draft.file)) fs.rmSync(draft.file, { force: true });
  return catalog(env);
}

/** Folders a skill may be deleted from: the personal and project skill folders, never a linked folder or a package. */
function skillRoots(env: CustomizeEnv) {
  return [
    path.join(env.agentDir, 'skills'),
    agentsSkillsDir(),
    ...(env.project ? [path.join(env.project, '.pi', 'skills'), path.join(env.project, '.agents', 'skills')] : []),
  ];
}

/** Delete a personal or project skill: its folder, or the single Markdown file it is. */
export async function deleteSkill(env: CustomizeEnv, file: string) {
  const isFolderSkill = path.basename(file).toLowerCase() === 'skill.md';
  const target = isFolderSkill ? path.dirname(file) : file;
  const parent = norm(path.dirname(target));
  if (!skillRoots(env).some((root) => norm(root) === parent)) throw new Error(tr('ag.skillNotDeletable'));
  // Drop its off-switch from settings too, so a later skill of the same name starts enabled.
  await setSkillDisabled(env, file, false);
  if (isFolderSkill) removeTree(target);
  else fs.rmSync(target, { force: true });
  return catalog(env);
}

/** Remove the skills `installSkillRepo` copied in from `repo`. */
export async function removeSkillRepo(env: CustomizeEnv, repo: string) {
  const root = path.join(env.agentDir, 'skills');
  let removed = 0;
  if (fs.existsSync(root)) {
    for (const e of fs.readdirSync(root, { withFileTypes: true })) {
      const mark = path.join(root, e.name, SOURCE_MARK);
      if (e.isDirectory() && fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === repo) {
        removeTree(path.join(root, e.name));
        removed++;
      }
    }
  }
  // Saying "uninstalled" when nothing was found would hide that these skills have to be deleted by hand.
  if (!removed) throw new Error(tr('ag.nothingToRemove'));
  return catalog(env);
}

export async function deletePrompt(env: CustomizeEnv, file: string) {
  ownPromptFile(env, file);
  fs.rmSync(file, { force: true });
  return catalog(env);
}

/**
 * Claude Code's skills are never loaded on their own. They are offered once: `claudeSkillsDir()` is
 * listed here until it is added to pi's skill paths (import) or the user declines.
 */
function claudeSkillsOffer(env: CustomizeEnv): { dir: string; count: number } | null {
  if (env.claudeSkillsDeclined) return null;
  const dir = claudeSkillsDir();
  const settings = readJson(userSettings(env));
  const paths: unknown[] = Array.isArray(settings.skills) ? settings.skills : [];
  if (
    paths.some((e) => typeof e === 'string' && !e.startsWith('-') && norm(path.resolve(env.agentDir, e)) === norm(dir))
  )
    return null;
  try {
    const count = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'SKILL.md'))).length;
    return count ? { dir, count } : null;
  } catch {
    return null;
  }
}

/** Load Claude Code's skills in place (a path in pi's settings), so edits made in either tool stay in sync. */
export async function importClaudeSkills(env: CustomizeEnv) {
  const file = userSettings(env);
  const settings = readJson(file);
  const list: unknown[] = Array.isArray(settings.skills) ? settings.skills : [];
  settings.skills = [...list, claudeSkillsDir()];
  writeJson(file, settings);
  return catalog(env);
}

/** Only files that belong to the catalog may be previewed. */
export function readCustomizeFile(file: string): string {
  if (!/\.(md|json)$/i.test(file)) throw new Error(tr('ag.onlyMdJson'));
  const text = fs.readFileSync(file, 'utf8');
  return text.length > 200_000 ? `${text.slice(0, 200_000)}\n\n${tr('ag.truncated')}` : text;
}

// ------------------------------------------------------------ connectors (MCP servers)

type RawServer = Record<string, any>;
const isRecord = (value: unknown): value is RawServer => !!value && typeof value === 'object' && !Array.isArray(value);
/** A project entry without an endpoint only overrides the global server's settings. */
const OVERRIDE_KEYS = ['enabled', 'exposure', 'toolExposure'] as const;
const hasEndpoint = (raw: RawServer) => typeof raw.url === 'string' || typeof raw.command === 'string';
const isOverrideEntry = (raw: RawServer) =>
  raw.command === undefined && raw.url === undefined && raw.type === undefined;

interface EffectiveConnector {
  name: string;
  scope: 'user' | 'project';
  config: RawServer;
  overridden: boolean;
}

/** The servers pi loads: project entries replace global ones, bare entries override settings. */
function effectiveConnectors(env: CustomizeEnv): EffectiveConnector[] {
  const out = new Map<string, EffectiveConnector>();
  const userServers = readJson(mcpFile(env, 'user')).mcpServers;
  if (isRecord(userServers)) {
    for (const [name, raw] of Object.entries(userServers)) {
      // The built-in name is reserved; a hand-edited mcp.json entry cannot shadow or replace it.
      if (isBuiltinMcpName(name)) continue;
      if (isRecord(raw) && hasEndpoint(raw)) out.set(name, { name, scope: 'user', config: raw, overridden: false });
    }
  }
  if (!env.project) return [...out.values()];
  const projectServers = readJson(mcpFile(env, 'project')).mcpServers;
  if (!isRecord(projectServers)) return [...out.values()];
  for (const [name, raw] of Object.entries(projectServers)) {
    if (isBuiltinMcpName(name)) continue;
    if (!isRecord(raw)) continue;
    if (isOverrideEntry(raw)) {
      const base = out.get(name);
      if (!base || base.scope !== 'user') continue;
      const merged = { ...base.config };
      for (const key of OVERRIDE_KEYS) if (key in raw) merged[key] = raw[key];
      out.set(name, { ...base, config: merged, overridden: true });
    } else if (hasEndpoint(raw)) {
      out.set(name, { name, scope: 'project', config: raw, overridden: false });
    }
  }
  return [...out.values()];
}

/** Effective MCP servers for a project, without loading skills, plugins or prompts. */
export function connectors(env: CustomizeEnv): ConnectorInfo[] {
  const out: ConnectorInfo[] = [];
  for (const { name, scope, config: raw, overridden } of effectiveConnectors(env)) {
    const http = typeof raw.url === 'string';
    const stdio = typeof raw.command === 'string';
    const toolExposure = isRecord(raw.toolExposure)
      ? Object.fromEntries(
          Object.entries(raw.toolExposure).filter((entry): entry is [string, McpExposure] =>
            (MCP_EXPOSURES as readonly string[]).includes(entry[1]),
          ),
        )
      : undefined;
    out.push({
      name,
      scope,
      overridden,
      transport: http ? 'http' : 'stdio',
      target: http ? raw.url : [raw.command, ...(Array.isArray(raw.args) ? raw.args : [])].join(' '),
      command: stdio ? raw.command : undefined,
      args: stdio && Array.isArray(raw.args) ? raw.args.map(String) : undefined,
      url: http ? raw.url : undefined,
      pairs: Object.entries<any>((http ? raw.headers : raw.env) ?? {}).map(([k, v]) => `${k}${http ? ': ' : '='}${v}`),
      description: typeof raw.description === 'string' ? raw.description : undefined,
      enabled: raw.enabled !== false,
      chatAvailable: raw.chatAvailable === true,
      exposure: MCP_EXPOSURES.includes(raw.exposure) ? raw.exposure : DEFAULT_MCP_EXPOSURE,
      ...(typeof raw.timeout === 'number' ? { timeout: raw.timeout } : {}),
      ...(MCP_PROTOCOLS.includes(raw.protocol) ? { protocol: raw.protocol as McpProtocol } : {}),
      ...(stdio && typeof raw.cwd === 'string' ? { cwd: raw.cwd } : {}),
      ...(toolExposure && Object.keys(toolExposure).length ? { toolExposure } : {}),
      ...(http && typeof raw.auth?.provider === 'string' ? { auth: { provider: raw.auth.provider } } : {}),
      ...(http && isRecord(raw.oauth) ? { oauth: raw.oauth } : {}),
      tools: env.mcpTools?.(name) ?? [],
    });
  }
  if (env.computerUse?.available) {
    out.unshift({
      name: COMPUTER_USE_MCP_NAME,
      builtin: true,
      scope: 'user',
      overridden: false,
      transport: 'stdio',
      target: tr('connectors.computerUse.target'),
      pairs: [],
      description: tr('connectors.computerUse.description'),
      enabled: env.computerUse.enabled,
      chatAvailable: false,
      exposure: 'direct',
      tools: env.mcpTools?.(COMPUTER_USE_MCP_NAME) ?? [],
    });
  }
  return out;
}

const splitPair = (line: string, sep: string): [string, string] | null => {
  const i = line.indexOf(sep);
  return i > 0 ? [line.slice(0, i).trim(), line.slice(i + 1).trim()] : null;
};

export function saveConnector(env: CustomizeEnv, draft: ConnectorDraft): Promise<CustomizeCatalog> {
  const name = draft.name.trim();
  if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error(tr('ag.nameRuleShort'));
  if (isBuiltinMcpName(name) || (draft.originalName !== undefined && isBuiltinMcpName(draft.originalName))) {
    throw new Error(tr('connectors.builtinReadOnly'));
  }
  const file = mcpFile(env, draft.scope);
  const config = readJson(file);
  const servers: Record<string, RawServer> = isRecord(config.mcpServers) ? config.mcpServers : {};
  const key = (n: string) => n.replace(/-/g, '_').toLowerCase();
  const otherFile =
    draft.scope === 'user' && env.project
      ? mcpFile(env, 'project')
      : draft.scope === 'project'
        ? mcpFile(env, 'user')
        : null;
  const otherServers = otherFile ? readJson(otherFile).mcpServers : undefined;
  const names = [...Object.keys(servers), ...(isRecord(otherServers) ? Object.keys(otherServers) : [])];
  const clash = names.find((n) => n !== name && n !== (draft.originalName ?? '') && key(n) === key(name));
  if (clash) throw new Error(tr('ag.connectorExists', { name: clash }));
  const previous = draft.originalName ? servers[draft.originalName] : undefined;
  const previousIsHttp = isRecord(previous) && typeof previous.url === 'string';
  // Start from the stored entry so fields this form does not edit (protocol, unknown future keys) survive.
  const entry: RawServer = isRecord(previous) ? { ...previous } : {};
  const fromPairs = (sep: string) =>
    Object.fromEntries((draft.pairs ?? []).map((l) => splitPair(l, sep)).filter((p): p is [string, string] => !!p));
  if (draft.transport === 'http') {
    const url = draft.url?.trim() ?? '';
    if (!/^https?:\/\//i.test(url)) throw new Error(tr('ag.needHttpUrl'));
    entry.url = url;
    for (const k of ['command', 'args', 'env', 'cwd']) delete entry[k];
    if (!previousIsHttp) {
      delete entry.type;
      delete entry.auth;
      delete entry.oauth;
    }
    const headers = fromPairs(':');
    if (Object.keys(headers).length) entry.headers = headers;
    else delete entry.headers;
    if (draft.auth !== undefined) {
      const provider = draft.auth?.provider?.trim();
      if (provider) entry.auth = { provider };
      else delete entry.auth;
    }
    if (draft.oauth !== undefined) {
      if (draft.oauth === null) delete entry.oauth;
      else if (isRecord(draft.oauth)) entry.oauth = draft.oauth;
      else throw new Error(tr('ag.badOAuth'));
    }
    if (draft.scope === 'project' && entry.auth) throw new Error(tr('ag.authGlobalOnly'));
  } else {
    const command = draft.command?.trim() ?? '';
    if (!command) throw new Error(tr('ag.needCommand'));
    entry.command = command;
    if (draft.args?.length) entry.args = draft.args;
    else delete entry.args;
    for (const k of ['url', 'headers', 'auth', 'oauth']) delete entry[k];
    if (previousIsHttp) delete entry.type;
    const env_ = fromPairs('=');
    if (Object.keys(env_).length) entry.env = env_;
    else delete entry.env;
    if (draft.cwd !== undefined) {
      if (draft.cwd === null || !draft.cwd.trim()) delete entry.cwd;
      else entry.cwd = draft.cwd.trim();
    }
  }
  if (draft.description?.trim()) entry.description = draft.description.trim();
  else delete entry.description;
  if (draft.chatAvailable !== undefined) {
    if (draft.chatAvailable) entry.chatAvailable = true;
    else delete entry.chatAvailable;
  }
  // The default is left out of the file, like pi's own config.
  if (draft.exposure !== undefined) {
    if (draft.exposure === DEFAULT_MCP_EXPOSURE) delete entry.exposure;
    else if (MCP_EXPOSURES.includes(draft.exposure)) entry.exposure = draft.exposure;
  }
  if (draft.timeout !== undefined) {
    if (draft.timeout === null) delete entry.timeout;
    else if (typeof draft.timeout === 'number' && Number.isFinite(draft.timeout) && draft.timeout > 0)
      entry.timeout = draft.timeout;
    else throw new Error(tr('ag.badTimeout'));
  }
  if (draft.protocol !== undefined) {
    if (draft.protocol === null || draft.protocol === 'auto') delete entry.protocol;
    else if (MCP_PROTOCOLS.includes(draft.protocol)) entry.protocol = draft.protocol;
    else throw new Error(tr('ag.badProtocol'));
  }
  if (draft.toolExposure !== undefined) {
    if (draft.toolExposure === null) delete entry.toolExposure;
    else if (isRecord(draft.toolExposure)) {
      const map: Record<string, McpExposure> = {};
      for (const [tool, value] of Object.entries(draft.toolExposure)) {
        if (!tool.trim()) continue;
        if (!(MCP_EXPOSURES as readonly string[]).includes(value as string))
          throw new Error(tr('ag.badToolExposure', { tool }));
        map[tool.trim()] = value;
      }
      if (Object.keys(map).length) entry.toolExposure = map;
      else delete entry.toolExposure;
    } else throw new Error(tr('ag.badToolExposure', { tool: '' }));
  }
  if (draft.originalName && draft.originalName !== name) delete servers[draft.originalName];
  servers[name] = entry;
  writeJson(file, { ...config, mcpServers: servers });
  // A project override inherits exposure/toolExposure changes made to the global entry.
  if (draft.scope === 'user' && env.project) {
    const projectFile = mcpFile(env, 'project');
    const projectConfig = readJson(projectFile);
    const projectServers: Record<string, RawServer> | undefined = isRecord(projectConfig.mcpServers)
      ? projectConfig.mcpServers
      : undefined;
    if (projectServers) {
      let changed = false;
      const original = draft.originalName;
      if (
        original &&
        original !== name &&
        isRecord(projectServers[original]) &&
        isOverrideEntry(projectServers[original]) &&
        !projectServers[name]
      ) {
        projectServers[name] = projectServers[original];
        delete projectServers[original];
        changed = true;
      }
      const override = projectServers[name];
      if (isRecord(override) && isOverrideEntry(override)) {
        if (draft.exposure !== undefined && 'exposure' in override) {
          delete override.exposure;
          changed = true;
        }
        if (draft.toolExposure !== undefined && 'toolExposure' in override) {
          delete override.toolExposure;
          changed = true;
        }
        if (Object.keys(override).length === 0) {
          delete projectServers[name];
          changed = true;
        }
      }
      if (changed) writeJson(projectFile, projectConfig);
    }
  }
  return catalog(env);
}

export async function setConnectorEnabled(
  env: CustomizeEnv,
  name: string,
  scope: 'user' | 'project',
  enabled: boolean,
): Promise<CustomizeCatalog> {
  if (isBuiltinMcpName(name)) {
    if (scope !== 'user' || !env.computerUse?.available) throw new Error(tr('ag.connectorMissing', { name }));
    await env.computerUse.setEnabled(enabled);
    return catalog(env);
  }
  if (scope === 'user' && env.project) {
    const userEntry = readJson(mcpFile(env, 'user')).mcpServers?.[name];
    const projectFile = mcpFile(env, 'project');
    const projectConfig = readJson(projectFile);
    const override = projectConfig.mcpServers?.[name];
    if (isRecord(userEntry) && isRecord(override) && isOverrideEntry(override)) {
      const next: RawServer = { ...override };
      const baseEnabled = userEntry.enabled !== false;
      if (enabled === baseEnabled) delete next.enabled;
      else next.enabled = enabled;
      if (Object.keys(next).length === 0) delete projectConfig.mcpServers[name];
      else projectConfig.mcpServers[name] = next;
      writeJson(projectFile, projectConfig);
      return catalog(env);
    }
  }
  const file = mcpFile(env, scope);
  const config = readJson(file);
  const entry = config.mcpServers?.[name];
  if (!entry) throw new Error(tr('ag.connectorMissing', { name }));
  if (enabled) delete entry.enabled;
  else entry.enabled = false;
  writeJson(file, config);
  return catalog(env);
}

export function removeConnector(env: CustomizeEnv, name: string, scope: 'user' | 'project'): Promise<CustomizeCatalog> {
  if (isBuiltinMcpName(name)) throw new Error(tr('connectors.builtinReadOnly'));
  const file = mcpFile(env, scope);
  const config = readJson(file);
  if (config.mcpServers?.[name]) delete config.mcpServers[name];
  writeJson(file, config);
  if (scope === 'user' && env.project) {
    const projectFile = mcpFile(env, 'project');
    const projectConfig = readJson(projectFile);
    const override = projectConfig.mcpServers?.[name];
    if (isRecord(override) && isOverrideEntry(override)) {
      delete projectConfig.mcpServers[name];
      writeJson(projectFile, projectConfig);
    }
  }
  return catalog(env);
}

/** Remove the project override entry of a user-scoped server, making the global entry apply again. */
export function clearConnectorOverride(env: CustomizeEnv, name: string): Promise<CustomizeCatalog> {
  if (isBuiltinMcpName(name)) throw new Error(tr('connectors.builtinReadOnly'));
  if (!env.project) throw new Error(tr('ag.needProject'));
  const file = mcpFile(env, 'project');
  const config = readJson(file);
  const entry = config.mcpServers?.[name];
  if (isRecord(entry) && isOverrideEntry(entry)) {
    delete config.mcpServers[name];
    writeJson(file, config);
  }
  return catalog(env);
}

/** Names of the effective MCP servers; disabled ones are left out when `enabledOnly` is set. */
export function mcpServerNames(env: CustomizeEnv, options?: { enabledOnly?: boolean }): string[] {
  return effectiveConnectors(env)
    .filter((c) => !options?.enabledOnly || c.config.enabled !== false)
    .map((c) => c.name);
}

/**
 * Config for a subagent's MCP extension: only the servers the caller named (all when undefined),
 * with codemode exposure turned into deferred because a subagent has tool_search but no codemode.
 */
export function subagentMcpConfig(env: CustomizeEnv, names?: readonly string[]): LoadedMcpConfig {
  const wanted = names ? new Set(names) : null;
  const servers: LoadedMcpConfig['servers'] = [];
  for (const c of effectiveConnectors(env)) {
    if (wanted && !wanted.has(c.name)) continue;
    const raw: RawServer = { ...c.config };
    const exposure = raw.exposure === 'codemode-deferred' ? 'codemode' : raw.exposure;
    if (exposure === undefined || exposure === 'codemode') raw.exposure = 'deferred';
    else if (exposure === 'direct' || exposure === 'deferred' || exposure === 'hidden') raw.exposure = exposure;
    else raw.exposure = 'deferred';
    if (isRecord(raw.toolExposure)) {
      raw.toolExposure = Object.fromEntries(
        Object.entries(raw.toolExposure).map(([tool, value]) => {
          const next = value === 'codemode' || value === 'codemode-deferred' ? 'deferred' : value;
          return [tool, (MCP_EXPOSURES as readonly string[]).includes(next) ? next : 'deferred'];
        }),
      );
    }
    const source = c.scope === 'project' ? mcpFile(env, 'project') : mcpFile(env, 'user');
    servers.push({
      name: c.name,
      // SAFETY: entries come from mcp.json, which pi validates before loading.
      config: raw as unknown as LoadedMcpConfig['servers'][number]['config'],
      source,
      scope: c.scope === 'project' ? 'project' : 'global',
      ...(c.overridden ? { override: mcpFile(env, 'project') } : {}),
    });
  }
  return { servers, errors: [] };
}

/**
 * MCP config for a normal (non-Chat) session. Same entries as pi's mcp.json loaders, minus the
 * reserved built-in name, which pi connects from the extension registration instead.
 */
export function sessionMcpConfig(env: CustomizeEnv): LoadedMcpConfig {
  const servers: LoadedMcpConfig['servers'] = [];
  const errors: string[] = [];
  // Project MCP servers need the same trust decision as pi's own loader.
  const scoped = env.project && !env.projectTrusted ? { ...env, project: null } : env;
  const user = readJson(mcpFile(scoped, 'user'));
  let autoEnableCodemode = typeof user.autoEnableCodemode === 'boolean' ? user.autoEnableCodemode : undefined;
  if (scoped.project) {
    const project = readJson(mcpFile(scoped, 'project'));
    if (typeof project.autoEnableCodemode === 'boolean') autoEnableCodemode = project.autoEnableCodemode;
  }
  for (const c of effectiveConnectors(scoped)) {
    const validated = validateMcpServerConfig(c.name, c.config);
    const source = c.scope === 'project' ? mcpFile(scoped, 'project') : mcpFile(scoped, 'user');
    if (validated.kind === 'invalid') {
      errors.push(`${source}: ${validated.error}`);
      continue;
    }
    servers.push({
      name: c.name,
      // SAFETY: validated by pi-mcp's validator above.
      config: validated.config as unknown as LoadedMcpConfig['servers'][number]['config'],
      source,
      scope: c.scope === 'project' ? 'project' : 'global',
      ...(c.overridden ? { override: mcpFile(scoped, 'project') } : {}),
    });
  }
  return {
    servers,
    errors,
    ...(autoEnableCodemode === undefined ? {} : { autoEnableCodemode }),
    ...(scoped.project && fs.existsSync(mcpFile(scoped, 'project'))
      ? { projectConfig: mcpFile(scoped, 'project') }
      : {}),
  };
}

/** Tool names pi registers for servers with MCP resources. */
const MCP_RESOURCE_TOOL_NAMES = ['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'] as const;

export interface ChatMcpAccess {
  /** Filtered config for the Chat session's MCP extension: only servers opted into Chat. */
  config: LoadedMcpConfig;
  /** Names of the servers loaded in Chat. */
  servers: string[];
  /** Tool name/pattern allowlist additions for the Chat session. */
  toolAllowlist: string[];
  /** Whether a Chat session may call this tool (an opted-in MCP server's tool or resource tool). */
  allowsTool(name: string): boolean;
}

/**
 * MCP servers available in a Chat session. Chat has neither codemode nor tool_search, so servers
 * explicitly enabled for Chat keep their `hidden` tools hidden and otherwise expose tools directly.
 * Servers not opted in are not loaded at all.
 */
export function chatMcpAccess(env: CustomizeEnv): ChatMcpAccess {
  const servers: LoadedMcpConfig['servers'] = [];
  const errors: string[] = [];
  const names: string[] = [];
  for (const c of effectiveConnectors(env)) {
    if (c.config.chatAvailable !== true || c.config.enabled === false) continue;
    const mapped: RawServer = {
      ...c.config,
      exposure: c.config.exposure === 'hidden' ? 'hidden' : 'direct',
    };
    if (isRecord(c.config.toolExposure)) {
      mapped.toolExposure = Object.fromEntries(
        Object.entries(c.config.toolExposure).map(([tool, value]) => [tool, value === 'hidden' ? 'hidden' : 'direct']),
      );
    }
    if (mapped.exposure === 'hidden') continue;
    const validated = validateMcpServerConfig(c.name, mapped);
    const source = c.scope === 'project' ? mcpFile(env, 'project') : mcpFile(env, 'user');
    if (validated.kind === 'invalid') {
      errors.push(`${source}: ${validated.error}`);
      continue;
    }
    servers.push({
      name: c.name,
      // SAFETY: validated by pi-mcp's validator above.
      config: validated.config as unknown as LoadedMcpConfig['servers'][number]['config'],
      source,
      scope: c.scope === 'project' ? 'project' : 'global',
      ...(c.overridden ? { override: mcpFile(env, 'project') } : {}),
    });
    names.push(c.name);
  }
  const prefixes = names.map((name) => `${mcpNamespace(name)}__`);
  const patterns = prefixes.map((prefix) => `${prefix}*`);
  const toolAllowlist = names.length ? [...patterns, ...MCP_RESOURCE_TOOL_NAMES] : [];
  const resourceTools = new Set<string>(names.length ? MCP_RESOURCE_TOOL_NAMES : []);
  return {
    config: { servers, errors },
    servers: names,
    toolAllowlist,
    allowsTool: (name) => resourceTools.has(name) || prefixes.some((prefix) => name.startsWith(prefix)),
  };
}

// ------------------------------------------------------------ plugins (pi packages)

/**
 * pi runs npm/git with inherited stdio and no `windowsHide`, which pops a console window on
 * Windows. Swap its two spawn helpers (private in the typings) for hidden, piped ones.
 */
function hideChildWindows(pm: DefaultPackageManager) {
  const patch = pm as unknown as {
    spawnCommand: (command: string, args: string[], options?: { cwd?: string }) => ReturnType<typeof spawn>;
    spawnCaptureCommand: (
      command: string,
      args: string[],
      options?: { cwd?: string; env?: NodeJS.ProcessEnv },
    ) => ReturnType<typeof spawn>;
  };
  const hidden = (command: string, args: string[], options?: { cwd?: string; env?: NodeJS.ProcessEnv }) =>
    spawn(command, args, {
      cwd: options?.cwd,
      env: { ...process.env, ...options?.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
  patch.spawnCommand = (command, args, options) => {
    const child = hidden(command, args, options);
    child.stdout?.resume();
    child.stderr?.resume();
    return child;
  };
  patch.spawnCaptureCommand = hidden;
  return pm;
}

function packageManager(env: CustomizeEnv) {
  const cwd = env.project ?? env.agentDir;
  const settingsManager = SettingsManager.create(cwd, env.agentDir, { projectTrusted: env.projectTrusted });
  return hideChildWindows(new DefaultPackageManager({ cwd, agentDir: env.agentDir, settingsManager }));
}

export async function installPlugin(env: CustomizeEnv, source: string, scope: 'user' | 'project') {
  const s = source.trim();
  if (!s) throw new Error(tr('ag.needPackage'));
  if (scope === 'project' && !env.project) throw new Error(tr('ag.needProjectShort'));
  const manager = packageManager(env);
  clearBrokenClone(manager.getInstalledPath(s, scope));
  healPackages(env);
  await manager.installAndPersist(s, { local: scope === 'project' });
  return catalog(env);
}

/** Files a working clone always has; a clone cut short can lack them. */
const CLONE_MARKERS = ['HEAD', 'config'];

/**
 * A clone cut short (the app closed, a virus scanner held a file) can leave a folder whose `.git` lacks HEAD or config.
 * pi takes any existing folder for an installed package and tries to update it, so it fails on every retry; clear it,
 * and the next install or session start clones it afresh.
 */
function clearBrokenClone(dir: string | undefined) {
  const git = dir && path.join(dir, '.git');
  if (!dir || !git || !fs.existsSync(git) || CLONE_MARKERS.every((name) => fs.existsSync(path.join(git, name)))) return;
  try {
    removeTree(dir);
  } catch {
    // Held open by another program: the install reports its own error and the next try gets another chance.
  }
}

/** Delete a folder tree. Git marks its object files read-only, which Windows refuses to delete until the flag is cleared. */
function removeTree(dir: string) {
  const writable = (p: string) => {
    for (const e of fs.readdirSync(p, { withFileTypes: true })) {
      const child = path.join(p, e.name);
      if (e.isDirectory()) writable(child);
      else fs.chmodSync(child, 0o666);
    }
  };
  try {
    writable(dir);
  } catch {
    /* removed below or reported by rmSync */
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

const CLONE_TIMEOUT_MS = 120_000;
const SOURCE_MARK = '.pi-desktop-source';

function gitClone(repo: string, dest: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn('git', ['clone', '--depth', '1', repo, dest], {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderr = '';
    child.stderr?.on('data', (d) => {
      stderr += d;
    });
    const timer = setTimeout(() => child.kill(), CLONE_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(stderr.trim().split(/\r?\n/).pop() || `git clone exited with code ${code}`));
    });
  });
}

/**
 * Copy the skills of a git repository (every folder with a SKILL.md under `subdir`) into the personal skills folder.
 * Unlike a pi package this never runs npm in the clone, which suits repositories whose package.json is for their own development.
 * Installing again updates the copies.
 */
export async function installSkillRepo(env: CustomizeEnv, repo: string, subdir: string) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-skills-'));
  try {
    const clone = path.join(tmp, 'repo');
    await gitClone(repo, clone);
    const root = path.join(clone, subdir);
    const names = fs.existsSync(root)
      ? fs
          .readdirSync(root, { withFileTypes: true })
          .filter((e) => e.isDirectory() && fs.existsSync(path.join(root, e.name, 'SKILL.md')))
          .map((e) => e.name)
      : [];
    if (!names.length) throw new Error(tr('ag.noSkillsInRepo', { repo }));
    const dest = path.join(env.agentDir, 'skills');
    fs.mkdirSync(dest, { recursive: true });
    for (const name of names) {
      fs.cpSync(path.join(root, name), path.join(dest, name), { recursive: true, force: true });
      // Remembers where the copy came from, so uninstalling removes exactly what this installed.
      fs.writeFileSync(path.join(dest, name, SOURCE_MARK), repo, 'utf8');
    }
  } finally {
    try {
      removeTree(tmp);
    } catch {
      /* the temp folder is cleared by the system eventually */
    }
  }
  return catalog(env);
}

/** Clear the broken clones among the configured packages. Runs before an install or update and when a session starts. */
export function healPackages(env: CustomizeEnv) {
  try {
    for (const p of packageManager(env).listConfiguredPackages()) clearBrokenClone(p.installedPath);
  } catch {
    // Healing is best effort; the operation that follows reports a real failure.
  }
}

export async function removePlugin(env: CustomizeEnv, source: string, scope: 'user' | 'project') {
  const removed = await packageManager(env).removeAndPersist(source, { local: scope === 'project' });
  if (!removed)
    throw new Error(
      tr('ag.pluginNotIn', { source, scope: tr(scope === 'project' ? 'ag.scopeProject' : 'ag.scopeGlobal') }),
    );
  return catalog(env);
}

export async function updatePlugins(env: CustomizeEnv, source: string | null) {
  healPackages(env);
  await packageManager(env).update(source ?? undefined);
  return catalog(env);
}

/** Every file a package brings, with whether the entry's filters leave it on. */
export async function pluginResources(
  env: CustomizeEnv,
  source: string,
  scope: 'user' | 'project',
): Promise<PluginResource[]> {
  const resolved = await packageManager(env).resolve(async () => 'skip');
  const out: PluginResource[] = [];
  for (const kind of PLUGIN_RESOURCE_KINDS) {
    for (const r of resolved[kind]) {
      const m = r.metadata;
      if (m.origin !== 'package' || m.source !== source || m.scope !== scope) continue;
      out.push({ kind, path: r.path, name: packageRelative(m.packageRoot ?? m.baseDir, r.path), enabled: r.enabled });
    }
  }
  return out;
}

const posix = (p: string) => p.split(path.sep).join('/');
const packageRelative = (root: string | undefined, file: string) => posix(root ? path.relative(root, file) : file);

/** Writes `-<file>` (force exclude) or removes it on the package entry; empty filter lists are dropped since `[]` means "none". */
export async function setPluginResource(
  env: CustomizeEnv,
  source: string,
  scope: 'user' | 'project',
  resource: PluginResource,
  enabled: boolean,
) {
  const sm = SettingsManager.create(env.project ?? env.agentDir, env.agentDir, { projectTrusted: env.projectTrusted });
  const project = scope === 'project';
  const list = [...((project ? sm.getProjectSettings() : sm.getGlobalSettings()).packages ?? [])];
  const at = list.findIndex((p) => (typeof p === 'string' ? p : p.source) === source);
  if (at < 0) throw new Error(tr('ag.pluginNotFound', { source }));
  const root = packageManager(env).getInstalledPath(source, scope);
  const rel = packageRelative(root, resource.path);
  const entry = typeof list[at] === 'string' ? { source } : ({ ...(list[at] as object) } as PackageEntry);
  const patterns = (entry[resource.kind] ?? []).filter((p) => p !== `-${rel}` && p !== `+${rel}`);
  if (!enabled) patterns.push(`-${rel}`);
  if (patterns.length) entry[resource.kind] = patterns;
  else delete entry[resource.kind];
  const plain = Object.keys(entry).every((k) => k === 'source');
  list[at] = plain ? source : entry;
  if (project) sm.setProjectPackages(list);
  else sm.setPackages(list);
  await sm.flush();
  return catalog(env);
}

// ------------------------------------------------------------ catalog

/**
 * The pi packages this environment has configured, with the folder each is installed in. The desktop
 * plugins are read from the same list: a plugin is just a package that also declares `piDesktop`.
 */
export function configuredPackages(
  env: CustomizeEnv,
): { source: string; scope: 'user' | 'project'; root: string | null }[] {
  const manager = packageManager(env);
  return manager.listConfiguredPackages().map((p) => ({
    source: p.source,
    scope: p.scope,
    root: p.installedPath ?? manager.getInstalledPath(p.source, p.scope) ?? null,
  }));
}

export async function catalog(env: CustomizeEnv): Promise<CustomizeCatalog> {
  const { loader } = await loadResources(env);
  const plugins: PluginInfo[] = packageManager(env)
    .listConfiguredPackages()
    .map((p) => ({
      source: p.source,
      scope: p.scope,
      installedPath: p.installedPath,
      filtered: p.filtered,
    }));
  const prompts: PromptInfo[] = loader.getPrompts().prompts.map((p) => ({
    name: p.name,
    description: p.description,
    file: p.filePath,
    scope: scopeOf(p.sourceInfo),
  }));
  return {
    skills: collectSkills(env, loader.getSkills()),
    connectors: connectors(env),
    plugins,
    prompts,
    dirs: {
      agent: env.agentDir,
      skills: path.join(env.agentDir, 'skills'),
      agentsSkills: agentsSkillsDir(),
      prompts: path.join(env.agentDir, 'prompts'),
    },
    claudeSkills: claudeSkillsOffer(env),
    project: env.project,
    projectTrusted: env.projectTrusted,
  };
}
