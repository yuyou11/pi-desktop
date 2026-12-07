import { defineMessages } from '../define';

export const personas = defineMessages({
  'page.personas': { en: 'Personas', zh: '人格' },
  'sidebar.personas': { en: 'Personas', zh: '人格' },
  'sidebar.personasHint': { en: 'Cards a new session can adopt', zh: '新会话可以选择的人格卡片' },

  'personas.title': { en: 'Personas', zh: '人格' },
  'personas.sub': {
    en: 'Cards a new Chat or Code session can adopt. Everything is optional; leave a field empty when it does not matter.',
    zh: '新建 Chat 或 Code 会话时可以选择的人格卡片。所有字段都可以留空。',
  },
  'personas.new': { en: 'New persona', zh: '新建人格' },
  'personas.empty': {
    en: 'No personas yet. Create one to give a session a voice.',
    zh: '还没有人格卡片。新建一个，让会话带上一个身份。',
  },
  'personas.untitled': { en: 'Untitled persona', zh: '未命名人格' },
  'personas.name': { en: 'Name', zh: '名称' },
  'personas.namePlaceholder': { en: 'e.g. Patient architect', zh: '例如：耐心的架构师' },
  'personas.identity': { en: 'Simulated identity', zh: '模拟身份' },
  'personas.identityPlaceholder': {
    en: 'e.g. A backend engineer with ten years of payments and infrastructure work, who speaks plainly.',
    zh: '例如：一位做了十年支付和基础设施的后端工程师，说话直接。',
  },
  'personas.personality': { en: 'Personality', zh: '性格' },
  'personas.personalityPlaceholder': {
    en: 'e.g. Calm and practical, with dry humour. Never flatters, never lectures.',
    zh: '例如：冷静、务实，有点冷幽默；不奉承，也不说教。',
  },
  'personas.background': { en: 'Background', zh: '背景' },
  'personas.backgroundPlaceholder': {
    en: 'e.g. Maintained high-traffic systems in finance; reads logs and data before drawing conclusions.',
    zh: '例如：在金融行业维护过高并发系统，习惯先看数据和日志再下结论。',
  },
  'personas.requirements': { en: 'What you want from the model', zh: '对模型的要求' },
  'personas.requirementsPlaceholder': {
    en: 'e.g. Lead with the conclusion; no emoji; read the code before changing it; say when unsure.',
    zh: '例如：先给结论再解释；不要用 emoji；改动前先读代码；不确定时直说。',
  },
  'personas.replaceIdentity': { en: 'Replace the default identity', zh: '替换默认身份' },
  'personas.replaceIdentityHint': {
    en: 'Use this card as the assistant’s base prompt. Tool rules, project instructions and the environment stay.',
    zh: '把这张卡片作为助手的基础提示词。工具规则、项目指令和环境信息仍然保留。',
  },
  'personas.replaceIdentityNeedsText': {
    en: 'Write an identity, personality or background first.',
    zh: '先填写身份、性格或背景。',
  },
  'personas.preview': { en: 'What the model sees', zh: '模型看到的内容' },
  'personas.replacesNote': {
    en: 'This card replaces the default assistant identity.',
    zh: '这张卡片会替换默认的助手身份。',
  },
  'personas.missing': { en: 'That persona no longer exists.', zh: '该人格已不存在。' },
  'personas.cover': { en: 'Cover', zh: '封面' },
  'personas.coverHint': {
    en: 'Optional. A picture that makes the card easy to spot.',
    zh: '可选。选一张图让卡片更好认。',
  },
  'personas.chooseCover': { en: 'Choose image', zh: '选择图片' },
  'personas.removeCover': { en: 'Remove image', zh: '移除图片' },
  'personas.coverPick': { en: 'Choose a cover image', zh: '选择封面图片' },
  'personas.coverImages': { en: 'Images', zh: '图片' },
  'personas.coverTooLarge': { en: 'That image is larger than 12 MB.', zh: '图片超过 12 MB。' },
  'personas.coverUnsupported': { en: 'Only PNG and JPEG images are supported.', zh: '只支持 PNG 和 JPEG 图片。' },
  'personas.total': { en: '{count} / {limit} characters', zh: '{count} / {limit} 字符' },
  'personas.save': { en: 'Save', zh: '保存' },
  'personas.cancel': { en: 'Cancel', zh: '取消' },
  'personas.edit': { en: 'Edit', zh: '编辑' },
  'personas.delete': { en: 'Delete', zh: '删除' },
  'personas.deleteTitle': { en: 'Delete "{name}"?', zh: '删除「{name}」？' },
  'personas.deleteBody': {
    en: 'Sessions already using it lose their persona on the next turn.',
    zh: '正在使用它的会话会在下一轮失去人格。',
  },
  'personas.saved': { en: 'Persona saved', zh: '人格已保存' },
  'personas.deleted': { en: 'Persona deleted', zh: '人格已删除' },
  'personas.none': { en: 'No persona', zh: '不使用人格' },
  'personas.manage': { en: 'Manage personas…', zh: '管理人格…' },
  'personas.label': { en: 'Persona', zh: '人格' },
  'personas.noIdentity': { en: 'No identity yet', zh: '还没有身份' },
});
