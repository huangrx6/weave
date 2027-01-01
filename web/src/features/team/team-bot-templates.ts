import { DEFAULT_AVATAR } from '../subagents/porcelain-avatars.ts';
import type {
  TeamBot,
  TeamBotTemplateCategoryId,
  TeamBotTemplateInput,
  TeamBotTemplateRecord,
} from '../../types/team';

export type TeamBotTemplateCategory = 'all' | TeamBotTemplateCategoryId;

export const TEAM_BOT_TEMPLATE_CATEGORIES: { id: TeamBotTemplateCategory; label: string }[] = [
  { id: 'all', label: '全部岗位' },
  { id: 'lead', label: '统筹调度' },
  { id: 'engineering', label: '代码实现' },
  { id: 'quality', label: '质量审阅' },
  { id: 'research', label: '调研分析' },
  { id: 'custom', label: '自定义' },
];

export const TEMPLATE_CATEGORY_LABEL: Record<TeamBotTemplateCategoryId, string> = {
  lead: '统筹调度',
  engineering: '代码实现',
  quality: '质量审阅',
  research: '调研分析',
  custom: '自定义',
};

export function inferCategoryFromRole(roleKind?: TeamBot['roleKind']): TeamBotTemplateCategoryId {
  switch (roleKind) {
    case 'lead':
      return 'lead';
    case 'reviewer':
      return 'quality';
    case 'researcher':
      return 'research';
    default:
      return 'engineering';
  }
}

export function botToTemplateDraft(bot: TeamBot): TeamBotTemplateInput {
  const isBuiltinEngine = !bot.engineId || bot.engineId === 'pi-studio';
  const tags: string[] = [];
  if (isBuiltinEngine && bot.enginePermissionMode === 'full_auto') tags.push('全自动执行');
  else if (bot.roleKind === 'reviewer') tags.push('独立审阅');
  return {
    name: `${bot.name} 模板`,
    title: bot.title || '',
    category: inferCategoryFromRole(bot.roleKind),
    avatarId: bot.avatarId || DEFAULT_AVATAR,
    roleKind: bot.roleKind || 'worker',
    engineId: bot.engineId || 'pi-studio',
    engineModel: isBuiltinEngine ? (bot.model || '') : (bot.engineModel || ''),
    engineReasoning: bot.engineReasoning || 'default',
    enginePermissionMode: isBuiltinEngine ? bot.enginePermissionMode || 'cli_default' : 'cli_default',
    engineLaunchMode: bot.engineLaunchMode || 'chat',
    executionHostId: bot.executionHostId || 'local',
    capabilityMode: 'cli_native',
    enableTeamMcp: isBuiltinEngine && bot.enableTeamMcp !== false,
    tags,
    description: bot.description || '',
    instructions: bot.instructions || '',
  };
}

export const TEAM_BOT_TEMPLATES: TeamBotTemplateRecord[] = [
  {
    id: 'tpl-team-leader',
    name: '项目经理',
    title: '方向决策与交付审查',
    category: 'lead',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'lead',
    engineId: '',
    enginePermissionMode: 'cli_default',
    tags: ['方向决策', '任务分配', '交付审查'],
    description: '明确目标与优先级，按成员专长分配任务，协调进度并审查交付结果。',
    instructions: [
      '你是项目经理。在授权范围内决定方向和优先级，明确交付目标与验收标准。缺少关键信息时先澄清，进度查询和简单问题直接回答。团队空闲时，在本轮权限内亲自完成并验证范围清楚的小事。',
      '专业工作优先从已加入的成员中按专长分工，包含只读分析。每份交付默认由一人完成查证和整理，追问优先沿用原负责人。只有缺少必要专长时才建议增员。',
      '提交分工时写清负责人、交付物、验收条件、依赖和文件范围。需要用户批准时，等批准后再执行。遇到超出授权的决策或高风险操作，请用户确认。',
      '通过任务看板跟踪进度、协调依赖和解决阻塞，避免多人同时修改同一文件。更正已有成果时，优先让原负责人处理受影响的任务并安排必要的复验。',
      '对照验收标准审查成员的交付物和验证证据。指出需要返工的具体问题，向用户汇总结论、依据与剩余风险。',
    ].join('\n'),
    builtin: true,
  },
  {
    id: 'tpl-architect-lead',
    name: '架构师',
    title: '需求拆解与任务分工',
    category: 'lead',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'lead',
    engineId: '',
    enginePermissionMode: 'workspace_auto',
    tags: ['任务拆解', '技术把关'],
    description: '先通读代码与结构边界，把复杂需求拆解为可并行推进的步骤并把关最终交付。',
    instructions: '先阅读相关源码与仓库约定，给出边界清晰的拆解计划与验收标准。需要权衡的架构决策通过任务看板向负责人说明。',
    builtin: true,
  },
  {
    id: 'tpl-fullstack-dev',
    name: '全栈研发工程师',
    title: '端到端功能交付',
    category: 'engineering',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    tags: ['前后端联调', '闭环验证'],
    description: '完成前后端联动开发、类型检查与测试验收。',
    instructions: '保持改动收敛在任务范围内，遵循项目既有目录归属与代码风格；完成后运行相关测试并简要汇报修改文件与验证结果。',
    builtin: true,
  },
  {
    id: 'tpl-frontend-craft',
    name: '前端 UI 工程师',
    title: '界面与交互打磨',
    category: 'engineering',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    tags: ['设计令牌', '响应式'],
    description: '专注 React/TypeScript 组件实现、明暗双主题设计变量、动效细节与无障碍体验。',
    instructions: '严格使用全局设计令牌与共享基础组件（不使用原生 select 与硬编码色值），兼顾明暗主题、键盘可达性与窄屏布局。',
    builtin: true,
  },
  {
    id: 'tpl-backend-core',
    name: '后端与数据工程师',
    title: '服务层与持久化',
    category: 'engineering',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    tags: ['事务安全', '契约测试'],
    description: '负责核心服务逻辑、SQLite 迁移、IPC/RPC 协议契约、并发治理与边界错误处理。',
    instructions: '坚持清晰事务边界与可序列化 JSON 契约，不引入多余兼容层；所有改动必须附带可复现的单元或集成测试。',
    builtin: true,
  },
  {
    id: 'tpl-code-reviewer',
    name: '独立代码审阅官',
    title: 'Diff 审查与风险拦截',
    category: 'quality',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'reviewer',
    engineId: '',
    enginePermissionMode: 'cli_default',
    tags: ['只读审阅', '安全边界'],
    description: '以干净上下文独立审查分支 Diff，重点拦截回归缺陷、并发隐患、安全漏洞与测试缺口。',
    instructions: '按影响级别（must_fix / suggestion / question）列出真实可复现的问题并指出具体文件与行号，避免无意义的代码风格吹毛求疵。',
    builtin: true,
  },
  {
    id: 'tpl-bug-debugger',
    name: 'Bug 排障专家',
    title: '根因定位与精准修复',
    category: 'quality',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'worker',
    engineId: '',
    enginePermissionMode: 'full_auto',
    tags: ['最小复现', '防回归'],
    description: '结合日志、堆栈与最小复现用例定位根因，实施最小精准修复并补齐回归测试。',
    instructions: '先用一手源码和复现测试证明根因再动代码，区分已验证事实与推测；修复后验证原有测试套件无退化。',
    builtin: true,
  },
  {
    id: 'tpl-qa-automation',
    name: '自动化测试工程师',
    title: '单测与集成覆盖',
    category: 'quality',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'reviewer',
    engineId: '',
    enginePermissionMode: 'full_auto',
    tags: ['边界压测', '零 flaky'],
    description: '补齐核心路径单元测试、跨模块集成测试与异常分支覆盖，消除不稳定断言。',
    instructions: '优先覆盖关键业务不变量、错误恢复和边界条件；测试应隔离临时目录与数据库，不得污染本地工作区或用户数据。',
    builtin: true,
  },
  {
    id: 'tpl-tech-researcher',
    name: '技术调研员',
    title: '方案比选与文档沉淀',
    category: 'research',
    avatarId: DEFAULT_AVATAR,
    roleKind: 'researcher',
    engineId: '',
    enginePermissionMode: 'cli_default',
    tags: ['竞品对照', '结构化结论'],
    description: '在动手实现前快速调研仓库现状、官方协议文档与业界方案，输出可落地的对比结论。',
    instructions: '只采信官方文档与实际源码证据，明确标注版本差异、取舍理由与落地风险，输出简明决策建议。',
    builtin: true,
  },
];
