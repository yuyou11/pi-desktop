// The agent host's calls, bound to one session hub. Pi-studio's host process and the `pi-remote` plugin
// (a hub living inside a plain pi) serve the very same set, so a remote client cannot tell them apart.
import { TEMPORARY_WORKSPACE } from '@shared/activity';
import { KB_MODEL_APPROX_BYTES } from '@shared/knowledge';
import {
  DEFAULT_SPEECH_MODEL,
  LOCAL_MODEL_IDS,
  isCustomSpeechConfigured,
  isSpeechModelId,
  normalizeCustomSpeechConfig,
} from '@shared/local-models';
import type { HOST_CHANNELS, HostResource } from '@shared/protocol';
import * as git from './git';
import { readCustomizeFile } from './customize';
import type { SessionHub } from './hub';
import type { ChannelService } from './channels/service';
import type { Scheduler } from './scheduler';

export type HostChannel = (typeof HOST_CHANNELS)[number];
type Handler = (...args: any[]) => unknown;

/** `getScheduler` is null where there is none (the plugin): the scheduled-task calls then say so. */
export function sessionHandlers(
  ready: Promise<SessionHub>,
  getScheduler: () => Scheduler | null,
  getChannels?: () => ChannelService | null,
): Record<HostChannel, Handler> {
  const channels = () => getChannels?.() ?? null;
  const withHub =
    (fn: (hub: SessionHub, ...args: any[]) => unknown): Handler =>
    async (...args) =>
      fn(await ready, ...args);
  /** Run a host-owned mutation, then tell every view of that resource to read it again. */
  const changed =
    (resource: HostResource, fn: (hub: SessionHub, ...args: any[]) => unknown): Handler =>
    async (...args) => {
      const h = await ready;
      const result = await fn(h, ...args);
      h.resourceChanged(resource);
      return result;
    };
  const speechModelArg = (value: unknown) => (isSpeechModelId(value) ? value : DEFAULT_SPEECH_MODEL);
  const scheduler = () => {
    const s = getScheduler();
    if (!s) throw new Error('Scheduled tasks are not available on this host.');
    return s;
  };
  return {
    'channels:state': withHub(async () => {
      const service = channels();
      if (!service) throw new Error('IM channels are not available on this host.');
      return service.state();
    }),
    'channels:save': withHub(async (_h, config) => {
      const service = channels();
      if (!service) throw new Error('IM channels are not available on this host.');
      return service.save(config);
    }),
    'channels:weixinQr': withHub(async () => {
      const service = channels();
      if (!service) throw new Error('IM channels are not available on this host.');
      return service.weixinLogin();
    }),
    'channels:weixinPoll': withHub(async (_h, qrcode) => {
      const service = channels();
      if (!service) throw new Error('IM channels are not available on this host.');
      return service.weixinPoll(String(qrcode));
    }),
    'personas:list': withHub((h) => h.personas.list()),
    'personas:save': withHub((h, draft) => {
      const card = h.personas.save(draft);
      // Cards are host-owned: every view showing one (the page, the composer, the session header) rereads.
      h.resourceChanged('personas');
      return card;
    }),
    'personas:remove': withHub((h, id) => {
      h.personas.remove(String(id));
      h.resourceChanged('personas');
    }),
    'personas:teams': withHub((h) => h.personas.teams()),
    'personas:saveTeam': withHub((h, draft) => {
      const team = h.personas.saveTeam(draft);
      h.resourceChanged('personas');
      return team;
    }),
    'personas:removeTeam': withHub((h, id) => {
      h.personas.removeTeam(String(id));
      h.resourceChanged('personas');
    }),
    'knowledge:list': withHub((h) => h.knowledge.list()),
    'knowledge:detail': withHub((h, id) => h.knowledge.detail(String(id))),
    'knowledge:browse': withHub((h, id, path) => h.knowledge.browse(String(id), String(path ?? ''))),
    'knowledge:create': withHub((h, draft) => h.knowledge.create(draft)),
    'knowledge:update': withHub((h, id, patch) => h.knowledge.update(String(id), patch ?? {})),
    'knowledge:addSources': withHub((h, id, sources) => h.knowledge.addSources(String(id), sources ?? [])),
    'knowledge:removeSource': withHub((h, id, path) => h.knowledge.removeSource(String(id), String(path))),
    'knowledge:removeFile': withHub((h, id, path) => h.knowledge.removeFile(String(id), String(path))),
    'knowledge:remove': withHub((h, id) => h.knowledge.remove(String(id))),
    // Fire and forget: the base's error field and `knowledge` progress events carry the outcome.
    'knowledge:index': withHub((h, id, force) => {
      void h.knowledge.index(String(id), { force: force === true }).catch(() => {});
    }),
    'knowledge:cancelIndex': withHub((h, id) => h.knowledge.cancel(String(id))),
    'knowledge:modelStatus': withHub((h) => h.knowledge.modelStatus()),
    'knowledge:downloadModel': withHub((h) => h.knowledge.downloadModel()),
    'knowledge:search': withHub((h, request) => h.knowledge.searchRequest(request)),
    'knowledge:cancelSearch': withHub((h, searchId) => h.knowledge.cancelSearch(String(searchId))),
    'localModels:status': withHub((h, speechModel) => [
      { id: 'embedding', totalBytes: KB_MODEL_APPROX_BYTES, ...h.knowledge.modelStatus() },
      h.speech.status(speechModelArg(speechModel)),
    ]),
    'localModels:download': withHub(async (h, id, speechModel) => {
      const model = String(id);
      if (!(LOCAL_MODEL_IDS as readonly string[]).includes(model)) throw new Error(`Unknown local model: ${model}`);
      if (model === 'embedding') {
        await h.knowledge.downloadModel();
        return;
      }
      await h.speech.download(speechModelArg(speechModel));
    }),
    'localModels:delete': withHub((h, id, speechModel) => {
      const model = String(id);
      if (!(LOCAL_MODEL_IDS as readonly string[]).includes(model)) throw new Error(`Unknown local model: ${model}`);
      if (model === 'embedding') {
        h.knowledge.deleteModel();
        return;
      }
      if (h.minutes.list().some((recording) => recording.status !== 'saved')) {
        throw new Error('Stop the current minutes recording before deleting the speech model');
      }
      h.speech.delete(speechModelArg(speechModel));
    }),
    'minutes:list': withHub((h) => h.minutes.list()),
    'minutes:start': withHub(async (h, speechModel, customConfig) => {
      const model = speechModelArg(speechModel);
      if (model === 'custom-openai') {
        const custom = normalizeCustomSpeechConfig(customConfig);
        if (!isCustomSpeechConfigured(custom)) {
          throw new Error('Configure the local OpenAI-compatible service URL and model first');
        }
        await h.customSpeech.prepare(custom);
        try {
          return h.minutes.start(model, custom);
        } catch (err) {
          await h.customSpeech.stop();
          throw err;
        }
      }
      return h.minutes.start(model);
    }),
    'minutes:audio': withHub((h, id, pcm) => h.minutes.appendAudio(String(id), String(pcm ?? ''))),
    'minutes:pause': withHub((h, id) => h.minutes.pause(String(id))),
    'minutes:resume': withHub((h, id) => h.minutes.resume(String(id))),
    'minutes:stop': withHub(async (h, id) => {
      try {
        return await h.minutes.stop(String(id));
      } finally {
        if (!h.minutes.list().some((recording) => recording.status !== 'saved')) {
          await h.customSpeech.stop();
        }
      }
    }),
    'minutes:rename': withHub((h, id, title) => h.minutes.rename(String(id), String(title ?? ''))),
    'minutes:delete': withHub((h, id) => h.minutes.remove(String(id))),
    'minutes:updateText': withHub((h, id, text) => h.minutes.updateText(String(id), String(text ?? ''))),
    'minutes:summarize': withHub((h, id, model) =>
      h.summarizeMinutes(String(id), typeof model === 'string' && model.trim() ? model : null),
    ),
    'sessions:setKnowledge': withHub((h, id, ids) =>
      h.setKnowledge(String(id), Array.isArray(ids) ? ids.map(String) : []),
    ),
    'personas:cover': changed('personas', (h, id) => h.personas.cover(String(id))),
    'sessions:fromPr': withHub((h, url, projects, parent, prefs, requestId) =>
      h.fromPr(url, projects, parent, prefs, requestId),
    ),
    'sessions:list': withHub((h) => h.list()),
    'sessions:create': withHub((h, opts) => h.create(opts)),
    'sessions:open': withHub((h, id) => h.open(id)),
    'sessions:state': withHub((h, id) => h.sessionState(id)),
    // Only this call is the user typing; tasks, peers and PR events reach `hub.prompt` directly.
    'sessions:prompt': withHub(async (h, id, payload, behavior, defaults) => {
      const result = await h.prompt(id, payload, behavior, 'user', defaults);
      const m = h.meta(id);
      h.activity.recordPrompt(m.kind, id, m.scratch ? TEMPORARY_WORKSPACE : m.projectPath);
      // The activity page counts prompts: a new one changes what it shows.
      h.resourceChanged('activity');
      return result;
    }),
    'sessions:respond': withHub((h, id, requestId, response) => h.respond(id, requestId, response)),
    'sessions:bash': withHub((h, id, command, options) => h.bash(id, command, options)),
    'sessions:setMode': withHub((h, id, mode) => h.setMode(id, mode)),
    'sessions:setStyle': withHub((h, id, style) => h.setStyle(id, style)),
    'sessions:update': withHub((h, id, patch) => h.update(id, patch)),
    'sessions:archive': withHub((h, id) => h.archive(id)),
    'sessions:unarchive': withHub((h, id) => h.unarchive(id)),
    'sessions:inspect': withHub((h, id) => h.inspect(id)),
    'sessions:remove': withHub((h, id) => h.remove(id)),
    'sessions:spawn': withHub((h, fromId, task, key, defaults) => h.spawn(fromId, task, key, defaults)),
    'sessions:abort': withHub((h, id) => h.abort(id)),
    'sessions:clearQueue': withHub((h, id) => h.clearQueue(id)),
    'sessions:newContext': withHub((h, id) => h.newContext(id)),
    'sessions:reload': withHub((h, id) => h.reload(id)),
    'sessions:compact': withHub((h, id, instructions) => h.compact(id, instructions)),
    'sessions:compactedHistory': withHub((h, id) => h.compactedHistory(id)),
    'sessions:handoffHistory': withHub((h, id) => h.handoffHistory(id)),
    'sessions:stats': withHub((h, id) => h.stats(id)),
    'sessions:exportHtml': withHub((h, id) => h.exportHtml(id)),
    'sessions:clone': withHub((h, id) => h.clone(id)),
    'sessions:messageAction': withHub((h, id, entryId, action) => h.messageAction(id, entryId, action)),
    'sessions:setModel': withHub((h, id, model) => h.setModel(id, model)),
    'sessions:setThinking': withHub((h, id, level) => h.setThinking(id, level)),
    'sessions:setFast': withHub((h, id, model, enabled) => h.setFast(id, model, enabled)),
    'sessions:commands': withHub((h, id) => h.commands(id)),
    'sessions:suggest': withHub((h, id, options) => h.suggest(id, options)),
    'sessions:side': withHub((h, id, chatId, input) => h.side(id, chatId, input)),
    'sessions:sideList': withHub((h, id) => h.sideList(id)),
    'sessions:sideCreate': withHub((h, id) => h.sideCreate(id)),
    'sessions:sideGet': withHub((h, id, chatId) => h.sideGet(id, chatId)),
    'sessions:sideStage': withHub((h, id, chatId, quote) => h.sideStage(id, chatId, quote)),
    'sessions:sideAbort': withHub((h, id, chatId) => h.sideAbort(id, chatId)),
    'sessions:sideReset': withHub((h, id, chatId) => h.sideReset(id, chatId)),
    'sessions:workIdeas': withHub((h) => h.workIdeas()),
    'sessions:changes': withHub((h, id) => h.changes(id)),
    'sessions:diff': withHub((h, id, base) => h.diff(id, base)),
    'sessions:setBase': withHub((h, id, ref) => h.setBase(id, ref)),
    'sessions:commits': withHub((h, id) => h.commits(id)),
    'sessions:commitChanges': withHub((h, id, hash) => h.commitChanges(id, hash)),
    'sessions:changeContent': withHub((h, id, file, hash, base) => h.changeContent(id, file, hash, base)),
    'sessions:pr': withHub((h, id) => h.prStatus(id)),
    'sessions:prThreads': withHub((h, id) => h.prThreads(id)),
    'sessions:prReply': withHub((h, id, threadId, body) => h.prReply(id, threadId, body)),
    'sessions:prResolve': withHub((h, id, threadId, resolved) => h.prResolve(id, threadId, resolved)),
    'sessions:files': withHub((h, id) => h.files(id)),
    'sessions:existing': withHub((h, id, paths) => h.existing(id, paths)),
    'sessions:readFile': withHub((h, id, rel) => h.readFile(id, rel)),
    'sessions:workspaceFile': withHub((h, id, file) => h.workspaceFile(id, file)),
    'sessions:search': withHub((h, id, query, caseSensitive) => h.search(id, query, caseSensitive)),
    'sessions:readImage': withHub((h, id, rel) => h.readImage(id, rel)),
    'sessions:readMedia': withHub((h, id, rel) => h.readMedia(id, rel)),
    'sessions:context': withHub((h, id) => h.context(id)),
    'sessions:stopTask': withHub((h, id, toolCallId) => h.stopTask(id, toolCallId)),
    'sessions:stopTasks': withHub((h, id) => h.stopAllTasks(id)),
    'sessions:importable': withHub((h, dir) => h.importable(dir)),
    'sessions:import': withHub((h, file) => h.importSession(file)),
    'deepseek:scan': withHub((h, zip) => h.scanChatExport(zip)),
    'deepseek:import': withHub((h, request) => h.importChats(request)),
    'cherry:scan': withHub((h, path) => h.scanCherryExport(String(path))),
    'cherry:import': withHub((h, request) => h.importCherryChats(request)),
    'git:branch': (dir) => git.currentBranch(dir),
    'git:branches': (dir) => git.branches(dir),
    'git:branchBases': (dir) => git.branchBases(dir),
    'git:defaultBranch': (dir) => git.defaultBranch(dir),
    'git:refresh': (dir) => git.fetchBase(dir),
    'agents:list': withHub((h) => h.agentCatalog()),
    'agents:tools': withHub((h) => h.toolOptions()),
    'agents:save': withHub((h, draft) => h.saveAgent(draft)),
    'agents:remove': withHub((h, name) => h.removeAgent(name)),
    'customize:list': withHub((h, project) => h.customize.list(project)),
    'customize:connectors': withHub((h, project) => h.customize.connectors(project)),
    'customize:readFile': (file) => readCustomizeFile(file),
    'customize:skillSetDisabled': changed('customize', (h, file, disabled, project) =>
      h.customize.setSkillDisabled(file, disabled, project),
    ),
    'customize:skillCreate': changed('customize', (h, draft, project) => h.customize.createSkill(draft, project)),
    'customize:promptCreate': changed('customize', (h, draft, project) => h.customize.createPrompt(draft, project)),
    'customize:promptDelete': changed('customize', (h, file, project) => h.customize.deletePrompt(file, project)),
    'customize:claudeImport': changed('customize', (h, project) => h.customize.importClaudeSkills(project)),
    'customize:claudeDismiss': changed('customize', (h, project) => h.customize.dismissClaudeSkills(project)),
    'customize:connectorSave': changed('customize', (h, draft, project) => h.customize.saveConnector(draft, project)),
    'customize:connectorSetEnabled': changed('customize', (h, name, scope, enabled, project) =>
      h.customize.setConnectorEnabled(name, scope, enabled, project),
    ),
    'customize:connectorRemove': changed('customize', (h, name, scope, project) =>
      h.customize.removeConnector(name, scope, project),
    ),
    'customize:connectorClearOverride': changed('customize', (h, name, project) =>
      h.customize.clearConnectorOverride(name, project),
    ),
    'customize:skillDelete': changed('customize', (h, file, project) => h.customize.deleteSkill(file, project)),
    'customize:skillsFromGitRemove': changed('customize', (h, repo, project) =>
      h.customize.removeSkillRepo(repo, project),
    ),
    'customize:skillsFromGit': changed('customize', (h, repo, subdir, project) =>
      h.customize.installSkillRepo(repo, subdir, project),
    ),
    'customize:pluginInstall': changed('customize', (h, source, scope, project) =>
      h.customize.installPlugin(source, scope, project),
    ),
    'customize:pluginRemove': changed('customize', (h, source, scope, project) =>
      h.customize.removePlugin(source, scope, project),
    ),
    'customize:pluginUpdate': changed('customize', (h, source, project) => h.customize.updatePlugins(source, project)),
    'customize:pluginResources': withHub((h, source, scope, project) =>
      h.customize.pluginResources(source, scope, project),
    ),
    'customize:pluginSetResource': changed('customize', (h, source, scope, resource, enabled, project) =>
      h.customize.setPluginResource(source, scope, resource, enabled, project),
    ),
    'plugins:list': withHub((h, project) => h.plugins.list(project)),
    'plugins:setEnabled': withHub((h, id, enabled, granted, project) => {
      const plugins = h.plugins.setEnabled(project, id, enabled, granted);
      // The Customize page shows the switch it just flipped; the sidebar reads it too.
      h.resourceChanged('plugins');
      return plugins;
    }),
    'activity:get': withHub((h) => h.activity.get()),
    'requests:getSettings': withHub((h) => h.requests.getSettings()),
    'requests:saveSettings': withHub((h, draft) => h.requests.saveSettings(draft)),
    'requests:list': withHub((h, query) => h.requests.list(query)),
    'requests:summary': withHub((h, query) => h.requests.summary(query)),
    'requests:preview': withHub((h, text, settings) => h.requests.preview(text, settings)),
    'tasks:list': withHub(() => scheduler().list()),
    'tasks:save': withHub((_h, draft) => scheduler().save(draft)),
    'tasks:setEnabled': withHub((_h, id, enabled) => scheduler().setEnabled(id, enabled)),
    'tasks:remove': withHub((_h, id) => scheduler().remove(id)),
    'tasks:run': withHub((_h, id) => scheduler().runNow(id)),
    'artifacts:list': withHub((h) => h.artifacts.list()),
    'artifacts:fromFile': withHub((h, sessionId, rel) => {
      const saved = h.artifacts.save({ source: h.resolvePath(sessionId, rel) });
      // The list the Artifacts page shows is the host's: announce the new one.
      h.resourceChanged('artifacts');
      return saved;
    }),
    'artifacts:remove': changed('artifacts', async (h, id, unpublish) => {
      await h.artifacts.remove(id, unpublish);
      return h.artifacts.list();
    }),
    'artifacts:publish': changed('artifacts', (h, id) => h.artifacts.publish(id)),
    'artifacts:unpublish': changed('artifacts', (h, id) => h.artifacts.unpublish(id)),
    'storage:get': withHub((h) => h.storage.info()),
    'storage:save': withHub((h, draft) => h.storage.save(draft)),
    'storage:test': withHub((h, draft) => h.storage.test(draft)),
    'web:get': withHub((h) => h.web.info()),
    'web:save': withHub((h, draft) => h.web.save(draft)),
    'web:test': withHub((h, engine, key) => h.web.test(engine, key)),
    'user:get': withHub((h) => h.userProfile()),
    'user:save': withHub((h, text) => h.saveUserProfile(text)),
    'models:list': withHub((h) => h.listModels()),
    'models:levels': withHub((h, model) => h.thinkingLevels(model)),
    'models:catalog': withHub((h) => h.admin.catalog()),
    'models:login': withHub((h, provider, authType, name) => h.admin.login(provider, authType, name)),
    'models:loginRespond': withHub((h, loginId, requestId, value) => h.admin.respond(loginId, requestId, value)),
    'models:loginCancel': withHub((h, loginId) => h.admin.cancel(loginId)),
    'models:logout': withHub((h, provider) => h.admin.logout(provider)),
    'models:endpointSave': withHub((h, draft) => h.admin.saveEndpoint(draft)),
    'models:endpointRemove': withHub((h, id) => h.admin.removeEndpoint(id)),
    'models:endpointDiscover': withHub((h, draft) => h.admin.discover(draft)),
    'models:providerModels': withHub((h, provider) => h.admin.providerModels(provider)),
    'models:refresh': withHub((h) => h.admin.refresh()),
  };
}
