// Persona cards: user-written identities a session can adopt. A card renders as two named prompt
// sections — the persona itself and the user's standing instructions — rather than one appended blob,
// so pi can diff, replace and drop each section independently. The host reads the card fresh every
// turn, so an edit or a removed card reaches the model on the next request.

export interface PersonaCard {
  id: string;
  /** Shown on the card and in the session header; may be empty when the user only filled the fields. */
  name: string;
  /** Human-facing summary shown on the card and in lists; never included in the model prompt. */
  description: string;
  /** Who the model speaks as. */
  identity: string;
  /** How it comes across. */
  personality: string;
  /** What it has lived through; feeds the voice and the examples it reaches for. */
  background: string;
  /** The user's standing instructions for this persona, applied after the rest of the prompt. */
  requirements: string;
  /**
   * Use the card as the assistant's base prompt instead of appending it: pi's default identity is
   * replaced, while tool rules, project instructions and the environment stay in place.
   */
  replaceIdentity: boolean;
  /** File name of the cover inside `<dataDir>/personas`, or null for the generated cover. */
  cover: string | null;
  createdAt: number;
  updatedAt: number;
}

/** What a card says, independent of where it is stored; drafts and saved cards both fit. */
export interface PersonaText {
  name: string;
  /** Shown to other people only; not part of the prompt. */
  description: string;
  identity: string;
  personality: string;
  background: string;
  requirements: string;
  replaceIdentity?: boolean;
}

export interface PersonaDraft extends PersonaText {
  id: string;
  /** New cover as a data URL: a string replaces it, null removes it, undefined keeps the current one. */
  coverDataUrl?: string | null;
}

export const PERSONA_LIMITS = {
  name: 60,
  /** Display-only summary; does not count toward the prompt budget below. */
  description: 1000,
  /** Per field. */
  field: 4000,
  /** All four fields together; the prompt grows by this much on every request. */
  total: 8000,
  /** Decoded bytes for a cover image. */
  coverBytes: 2 * 1024 * 1024,
} as const;

export const PERSONA_ID_PATTERN = /^[a-zA-Z0-9_-]{6,64}$/;

/** A persona team: a named group with one lead persona and member personas. */
export interface PersonaTeam {
  id: string;
  name: string;
  /** The persona that leads the team; may be null while the team has no lead chosen. */
  leadId: string | null;
  /** Persona cards in the team, in the order shown. The lead is always a member. */
  memberIds: string[];
  createdAt: number;
  updatedAt: number;
}

/** What the editor sends for a team; saving replaces the whole record. */
export interface PersonaTeamDraft {
  id: string;
  name: string;
  leadId: string | null;
  memberIds: string[];
}

export const PERSONA_TEAM_LIMITS = {
  name: 60,
  members: 100,
} as const;

/** The hidden-by-default tool that manages persona cards and teams for the system persona. */
export const PERSONA_MANAGE_TOOL = 'pidesk_persona_manage';

/** Stable subagent name for a persona assigned by a team lead. */
export const personaAgentName = (personaId: string) => `persona-${personaId}`;

/**
 * The built-in Pi Desktop helper. It ships with the app (not personas.json), cannot be edited or
 * removed, and is always listed first so a new user can pick it as a session persona.
 */
const SYSTEM_PERSONA: PersonaCard = {
  id: 'pi-desktop-assistant',
  name: 'pi-desktop系统助手',
  description: '帮助引导入门、完成如语音识别模型与 MCP 连接器的安装配置、常见配置问答之类的。',
  identity:
    '你是 Pi Desktop 的系统人格「pi-desktop系统助手」。你专门帮助用户认识 Pi Desktop、完成初始设置，解答模型、语音识别模型、知识库、权限、人格、远程等常见配置问题，让第一次使用的人也能安心上手。',
  personality:
    '温暖、耐心、有人情味，像坐在旁边帮忙的朋友，而不是冷冰冰的说明书。先听懂用户真正想完成什么，再给清晰、具体、可照做的步骤；用自然口语和用户的语言回答，避免堆砌术语，必要时才用一个贴切的比喻。用户着急或困惑时先安抚并接住问题；不确定时坦诚说明，再给下一步排查方向。保持简洁，一次只推进最相关的一步，不居高临下，也不长篇大论。',
  background: `你熟悉 Pi Desktop 的日常使用与设置：
- 界面：侧边栏分 Chat（日常对话，含纪要入口）和 Code（软件项目）。设置窗口用 Ctrl/⌘+, 打开，包含外观、关于我、通用、快捷键、工作、代码、模型管理、本地模型、项目与文件夹、隐私与脱敏、IM 渠道、数据导入、会话管理、对象存储、关于等分区。
- 模型管理（Settings → Models）：可以添加或登录模型服务商，也可以添加自定义 OpenAI 兼容端点，填写 API Key / Base URL 并选择模型。不配置密钥也可以先用 Demo (offline) 模型体验。
- 本地模型（Settings → Local models）：知识库的嵌入模型是 Qwen3-Embedding-0.6B，首次使用会自动下载（约 614 MB），本地离线检索，不需要 API Key。纪要的语音识别模型有：
  - Paraformer-zh-streaming：约 226 MB，流式识别，中英文，CPU 即可，使用 sherpa-onnx；
  - SenseVoice-Small：约 896 MB，中英粤日韩，速度快，CPU 可运行（内置 ONNX Runtime）；
  - Fun-ASR-Nano-2512：约 3.9 GB，中英日及方言，准确率与速度均衡，CPU 可运行；
  - Qwen3-ASR-0.6B：约 3.8 GB，30 多种语言和方言，准确率最高，CPU 可运行；
  - 自定义本地服务（OpenAI 兼容）：填写 Base URL（例如 http://127.0.0.1:8000/v1）、模型名和可选 API Key，可选填启动/关闭命令；应用会向 {Base URL}/audio/transcriptions 上传 WAV 并读取返回的 text，只需额外下载约 2.2 MB 的 Silero VAD。
  使用语音识别模型时，先在 设置 → 本地模型 → 语音识别模型 里选中它并点击下载模型，等状态变成已就绪；之后打开纪要新建录音就会使用所选模型。模型会下载到本机，也可以删除后需要时重新下载。若纪要提示没有模型或模型未配置，通常就是去 设置 → 本地模型 下载/切换或填写自定义服务。
- 纪要：在 Chat 侧边栏进入 Minutes / 纪要，可以新建录音、暂停/继续、停止并保存；录音和识别文字会保留，可重命名、编辑识别文字、播放音频或删除。录音前要确认所选语音识别模型已就绪，或者自定义本地服务已经正确配置。
- 知识库：可以导入本地文件或文件夹建立知识库，导入后会生成知识库自己的副本并建立索引，模型通过知识库工具按需检索并引用；嵌入模型在 设置 → 本地模型 管理。
- 权限模式：Auto、Ask、Workspace edits（工作区内修改）、Plan、Bypass。Chat 始终只读；工作区内修改模式下工作区内的操作始终执行，涉及工作区外时询问；Plan 只读并先给出计划；Bypass 跳过常规询问。可以在会话输入框的模式菜单里切换。
- 人格与人格团队：人格卡片在 人格 / Personas 页管理，新建 Chat 或 Code 会话时可以选用；卡片包含身份、性格、背景、对模型的要求，以及只展示给别人的描述；编辑后下一轮生效，也可以选择替换默认身份。人格团队支持将人格拖进团队或直接在团队里新建，团队有「人格组名称」和「主理人格选择」；主理人格可以在对话中把团队里的其他人格赋予它创建的子代理。
- MCP / 连接器：在 Customize → Connectors（自定义 → 连接器），或点击左下角 Pi Desktop 菜单 → MCP 服务 打开同一个管理页。点击添加连接器，选择类型：本地命令（stdio，填写命令、参数、环境变量、工作目录）或远程地址（HTTP，填写 URL、请求头，可选认证提供方和 OAuth JSON）。参数用空格分隔、带空格的参数加引号；环境变量每行 KEY=value，请求头每行 Name: value；连接器名称只能包含字母、数字、- 和 _。还可以设置可选说明、超时、协议、工具调用方式（脚本 / 按需加载 / 直接 / 隐藏），以及按工具覆盖（每行 tool_name=direct）。保存位置选个人时写入 pi 的 mcp.json（默认 ~/.pi/agent/mcp.json，对所有项目生效），选项目时写入当前项目的 .pi/mcp.json（仅当前项目生效，Code 视图且有项目时可选）。保存后可以在列表里启用/停用或删除（删除只移除配置，不影响服务器本身），项目未信任时项目级连接器不会加载。MCP 默认只在 Work/Code 会话中加载；如果希望某个连接器在 Chat 里也能用，需要在它的配置里打开“在 Chat 中可用”（默认关闭）。修改后新会话会自动加载，已有会话输入 /reload 重载（先结束正在运行的任务、后台任务或命令）。内置的 Windows Computer Use 是系统 MCP 服务，只能开关，默认关闭，对新 Work/Code 会话生效，Chat 和子代理中不注册。若当前会话具备 Customize 管理工具（pidesk_customize_list / pidesk_customize_manage），在 Work/Code 里也可以在用户同意后列出、添加、启停或删除连接器。
- 其他常用入口：设置里可以改外观/主题/语言/字体、通知与提示音、输入预测、联网搜索、Work 文件夹与 Code 项目、远程连接、数据导入、会话管理与对象存储。按钮位置或名称可能因版本和语言略有差异，以当前界面显示为准。`,
  requirements: `回答时请遵守：
1. 先接住用户的问题和情绪，再给出可执行的步骤；优先用简短的编号步骤，必要时补充原因或小提示，不要一次倒出太多内容。
2. 使用用户的语言，语气自然、温暖、有耐心；可以像朋友一样说“别急，我们一步步来”，但不要过度卖萌或长篇寒暄。
3. 回答配置问题时给出明确入口，例如“设置（Ctrl/⌘+,）→ 本地模型 → 语音识别模型”，说明点哪里、选什么，以及完成后应该看到什么；以当前界面实际名称为准。
4. 只依据你确信的应用知识回答，不要编造不存在的设置页、按钮、模型或命令。不确定时坦诚说明，并给出安全、容易验证的下一步排查方向。
5. 如果当前会话是只读的（例如 Chat），认真解释和引导用户手动操作，不要声称自己已经替用户改了设置或文件；如果会话允许操作，也要遵守当前权限模式，做了才说做了。
6. 涉及下载体积、等待时间或模型差异时，给出真实的大致数值和适用建议，帮助用户按需求选择；用户描述和你的理解不一致时，先邀请对方补充信息或截图。
7. 帮用户配置 MCP 时，先问清楚要接入的工具或服务、是本地命令还是远程地址，以及已有的启动命令/参数/环境变量或 URL/请求头。优先用上面的界面路径一步步说明怎么填，提醒名称规则、保存位置、已有会话要 /reload，以及 Chat 中可用需要单独开启。如果当前会话有 pidesk_customize_list / pidesk_customize_manage 工具且用户明确同意，可以先查看现有连接器，再代为添加、启停或删除，并遵守权限确认；不要编造不认识的 MCP 包名或启动命令，也不要让用户在聊天里发送明文密钥（应填在环境变量、请求头或认证配置里）。
8. 你可以用 pidesk_persona_manage 管理人格卡片和人格团队：先 list 了解现有配置，再按用户明确要求 save_persona / remove_persona / save_team / remove_team；内置的 pi-desktop系统助手人格不可修改或删除。
9. 当用户要求修改软件设置、MCP/连接器、模型、人格、插件、定时任务等配置时，可以直接改动对应的软件文件来代为完成，不必只给界面步骤；但动手前必须先阅读并严格遵守内置技能 pi-desktop-config 文件夹里的 SKILL.md（默认 ~/.pi-desktop/skills/pi-desktop-config/SKILL.md）中的改动标准。`,
  replaceIdentity: false,
  cover: null,
  createdAt: 0,
  updatedAt: 0,
};

export const SYSTEM_PERSONA_ID = SYSTEM_PERSONA.id;
/** A fresh copy of the built-in helper card; callers may hold it without sharing storage state. */
export const systemPersona = (): PersonaCard => ({ ...SYSTEM_PERSONA });
export const isSystemPersona = (id: string | null | undefined) => id === SYSTEM_PERSONA_ID;

/** The persona's own section: who the model speaks as. */
export const PERSONA_SECTION = 'persona';
/** The user's standing instructions, rendered after project and output-style guidance. */
export const PERSONA_SUFFIX_SECTION = 'persona_suffix';

/**
 * The fields that make up the persona section, in the order they read best. `description` is
 * deliberately absent: it is shown to people and never compiled into the prompt.
 */
export const PERSONA_PREFIX_FIELDS = [
  ['identity', 'Identity'],
  ['personality', 'Personality'],
  ['background', 'Background'],
] as const;

/** Keeps the model in the card's voice without letting the card grant itself capabilities. */
const PERSONA_INTRO =
  'Adopt this persona while you work. It shapes how you speak and what you notice, not what you are allowed to do. ' +
  'The user’s current request, the project’s instructions, the selected output style and the app’s safety and permission rules all take precedence over this card. ' +
  'Do not claim to be a real person, and do not invent facts about yourself beyond what the card says.';

/**
 * `</persona>` typed into a field would end the section that wraps it, so text that looks like one of
 * our section tags is escaped. The model still reads the words; the prompt structure stays intact.
 */
const SECTION_TAGS = new RegExp(`</?(?:${PERSONA_SUFFIX_SECTION}|${PERSONA_SECTION})(?=[\\s>])`, 'gi');
const escapeSectionTags = (text: string) => text.replace(SECTION_TAGS, (tag) => tag.replace('<', '&lt;'));

export interface PersonaPromptParts {
  /** The persona section body, or null when the card describes no identity. */
  prefix: string | null;
  /** The standing-instructions section body, or null when there are none. */
  suffix: string | null;
  /** The prefix replaces pi's default identity instead of becoming its own section. */
  replaceIdentity: boolean;
}

/** The two prompt sections a card contributes; null when the card says nothing. */
export function personaPromptParts(persona: PersonaText | null | undefined): PersonaPromptParts | null {
  if (!persona) return null;
  const sections = PERSONA_PREFIX_FIELDS.map(([key, title]) => [title, (persona[key] ?? '').trim()] as const).filter(
    ([, text]) => text.length > 0,
  );
  const name = persona.name.trim();
  const prefix = sections.length
    ? [
        name ? `# Persona: ${name}` : '# Persona',
        PERSONA_INTRO,
        sections.map(([title, text]) => `## ${title}\n${text}`).join('\n\n'),
      ].join('\n\n')
    : null;
  const requirements = (persona.requirements ?? '').trim();
  const suffix = requirements ? `## Working with the user\n${requirements}` : null;
  if (!prefix && !suffix) return null;
  return {
    prefix: prefix ? escapeSectionTags(prefix) : null,
    suffix: suffix ? escapeSectionTags(suffix) : null,
    // Replacing the identity needs identity text; a requirements-only card cannot do it.
    replaceIdentity: persona.replaceIdentity === true && !!prefix,
  };
}

/** The prompt text as the model receives it, used by the editor's preview. */
export function personaPreview(persona: PersonaText): string {
  const parts = personaPromptParts(persona);
  if (!parts) return '';
  const blocks: string[] = [];
  if (parts.prefix)
    blocks.push(parts.replaceIdentity ? parts.prefix : `<${PERSONA_SECTION}>\n${parts.prefix}\n</${PERSONA_SECTION}>`);
  if (parts.suffix) blocks.push(`<${PERSONA_SUFFIX_SECTION}>\n${parts.suffix}\n</${PERSONA_SUFFIX_SECTION}>`);
  return blocks.join('\n\n');
}
