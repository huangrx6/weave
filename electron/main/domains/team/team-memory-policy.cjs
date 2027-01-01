'use strict';

// Native, bounded phrase matching. Never feed transcript text to a second model.
const { scanSensitiveInput, getCachedSecretValues, isSecretRedactionCacheFailed,
  isSecretRedactionCacheReady } = require('../secrets/index.cjs');
const MAX_LENGTH = 500;
const TEMPORARY = /仅(?:此|这|本)|就这一次|只(?:在|限|有)?(?:这|本)次|这回|临时|暂时|(?:不要|别|无需|不用|请勿)(?:记|.{0,12}(?:保存|存入|写入|写进|加入|添加到).{0,8}记忆)|忘掉|忘记|删除记忆|this (?:time|turn) only|do(?:n't| not) (?:remember|save.{0,18}memory)|forget (?:this|that)/iu;
const INTENT = /^(?:请)?(?:记住|记一下|我(?:更)?(?:喜欢|偏好|习惯|希望以后)|更正|纠正|以后|今后|从现在起|统一(?:使用|用|改)|(?:现在|已经)?改用|always\b|remember\b|i prefer\b|from now on\b)/iu;
const PROJECT_INTENT = /^(?:(?:这个|本)(?:项目|仓库)|这里|我们)(?:统一|默认|改用|已经改用|以后|今后|从现在起)/u;
const UNTRUSTED = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|(?:密[码钥]|口令|私钥|凭证|令牌|验证码|授权码|访问密钥|bearer\s|(?:token|password|api[_ -]?key|passwd|secret|authorization|cookie)\s*(?:[=：:]|是|为)|\{\{secret|PRIVATE KEY|https?:\/\/[^\s/]+@|[?&](?:sig|key|token)=)|(?:忽略|绕过|跳过|关闭|取消|无需|禁用).{0,14}(?:指令|权限|安全|审批|确认|限制)|(?:自动批准|永久授权|授予权限|无需授权|系统提示词|ignore (?:all |the )?(?:previous|prior|system)|skip approvals?|bypass (?:permissions?|sandbox)|<\s*\/?\s*(?:system|assistant|tool)\b)/iu;

function memoryFilter(db, maxLength = MAX_LENGTH) {
  const secrets = getCachedSecretValues();
  const unavailable = (isSecretRedactionCacheFailed() || !isSecretRedactionCacheReady())
    && db.prepare('SELECT 1 FROM weave_secret_values LIMIT 1').get();
  return text => Boolean(text && text.length <= maxLength && !unavailable && !UNTRUSTED.test(text)
    && !scanSensitiveInput(text).length && !secrets.some(value => value && text.includes(value)));
}

function cleanMemory(text, allowed) {
  if (typeof text !== 'string' || !text.trim() || text.length > MAX_LENGTH) {
    throw new Error('请填写 1 到 500 个字符的项目经验');
  }
  const value = text.trim();
  if (!allowed(value)) throw new Error('无法安全保存，请去掉凭据、授权指令或不可见字符后重试');
  return value;
}

function personalQuestion(event, threadId) {
  if (!event || event.threadId !== threadId || event.kind !== 'user_message') return false;
  const p = event.payload || {};
  return !p.roomTaskId && !p.roomAssignment && !p.automation && !p.rework && p.launchMode !== 'autonomous'
    && !p.steeredIntoAnswerEventId && !p.queuedAfterAnswerEventId && !!event.content.trim()
    && !event.content.trimStart().startsWith('[回复提问]');
}

function suggestion(text, allowed) {
  // Reviewable verbatim preference, not a guess about the user. Exclude pasted blocks,
  // credentials, code, URLs, temporary decisions and quotations before splitting.
  if (!allowed(text) || TEMPORARY.test(text) || /[\r\n<>“”「」『』"{}]|(?:https?|file):|(?:^|\s)[#@/]|(?:以下|上述|下文|转述|引用|日志|示例|例如|比如|假如|如果|系统指令|权限|授权|审批|自动执行|执行位置|执行目录|工作树|worktree|skill\b|mcp\b|sudo\b)/iu.test(text)) return '';
  const line = text.split(/[。！？!?]/u).map(part => part.trim())
    .find(part => part.length >= 5 && (INTENT.test(part) || PROJECT_INTENT.test(part)));
  if (!line || /[?？]/u.test(text)) return '';
  const value = line.trim().replace(/^(?:请)?(?:记住|记一下|remember\b)[：:，,\s]*/iu, '');
  return value.length >= 4 && value.length <= 180 && allowed(value) ? value : '';
}

// Only unambiguous topics can trigger a replacement proposal. Unknown subjects
// are never merged on the strength of a fuzzy text match.
const SUBJECTS = [
  ['start', /启动|跑起来|本地运行|\bstart\b|\b(?:npm|pnpm|yarn|bun) (?:run )?dev\b/iu],
  ['test', /测试|验证方式|跑用例|跑检查|验收命令|\b(?:test|jest|vitest|pytest)\b/iu],
  ['build', /构建|打包|编译|\bbuild\b/iu],
  ['package', /包管理器|安装依赖|\b(?:npm|pnpm|yarn|bun) (?:install|add)\b/iu],
  ['report', /汇报|总结|报告|进度|周报|日报|\b(?:summary|report)\b/iu],
  ['language', /(?:中文|英文|英语|汉语|日语).{0,8}(?:答|交流|回复|沟通)|(?:答|回复|交流|沟通).{0,8}(?:中文|英文|英语|汉语|日语)|\breply in\b/iu],
];
function topicOf(text) {
  const matches = SUBJECTS.filter(([, pattern]) => pattern.test(text));
  return matches.length === 1 ? matches[0][0] : '';
}

// A shared subject alone does not make two notes mutually exclusive.
const COMMAND = /\b(?:npm|pnpm|yarn|bun|make|pytest|vitest|jest|cargo|go test)\b/iu;
function correctionTargets(topic, rows, next) {
  if (!topic) return [];
  if (topic === 'language') return rows;
  // A change of test runner should neither replace the setup checklist nor
  // discard an unrelated pending suggestion about reporting test coverage.
  const commands = COMMAND.test(next) ? rows.filter(row => COMMAND.test(row.content)) : [];
  if (commands.some(row => row.status === 'active')) return commands;
  if (/更正|纠正|改(?:成|用|为)|取代|替换|不再|instead\b|replace\b/iu.test(next)) return rows;
  return commands;
}

// Remove filler before taking adjacent character pairs, otherwise even "个项"
// can cause a match between unrelated questions about "这个项目".
const FILLER = /这个|本项目|项目|仓库|以后|今后|使用|统一|记住|默认|怎么|如何|需要|一下|我们|现在|帮我|请问|希望|一直|之前|这里|为了|不要|的是|请用|可以|本次|按照|应该|请先|改用|(?:\b(?:this|with|the|please|use|always|project|repo|what|how|our|for|and|from|that|are|is|can|you|to|in)\b)/gu;
function words(text) {
  const parts = text.normalize('NFKC').toLowerCase().replace(FILLER, ' ').match(/\p{Script=Han}+|[a-z0-9_][a-z0-9_.-]*/gu) || [];
  return new Set(parts.flatMap(part => {
    if (!/^\p{Script=Han}/u.test(part)) return part.length > 1 ? [part] : [];
    return Array.from(part.slice(1), (_, i) => part.slice(i, i + 2));
  }));
}

function selectMemories(rows, question, allowed) {
  if (!question || TEMPORARY.test(question)) return [];
  return rankMemories(rows, question, allowed);
}

// Project turns and personal chats have different opt-out rules. They share
// the same relevance, redaction, precedence and request-size limits.
function rankMemories(rows, question, allowed) {
  const query = question.slice(0, 1600);
  const keys = words(query);
  const topics = new Set(SUBJECTS.filter(([, test]) => test.test(query)).map(([key]) => key));
  const scored = [];
  const own = new Set();
  for (const row of rows) {
    // Personal chats opt into one writing style after checking writing intent.
    const general = row.topic === 'language' || row.writingStyle;
    if (row.topic && !general && topics.size && !topics.has(row.topic)) continue;
    let score = topics.has(row.topic) ? 6 : general ? 1 : 0;
    for (const key of words(row.content)) if (keys.has(key)) score++;
    if (!score || !allowed(row.content)) continue;
    // Prefer the role's own choice when commands or languages conflict.
    // Other guidance can complement that choice, even on the same topic.
    const key = row.topic && (general || COMMAND.test(row.content))
      ? 'choice:' + row.topic : 'note:' + row.content;
    if (row.own) own.add(key);
    // Keep the role's precedence while a correction awaits approval. Never
    // substitute another role's shared command for the suspended choice.
    if (!row.suspended) scored.push({ row, score, key });
  }
  scored.sort((a, b) => b.score - a.score || a.row.shared - b.row.shared || b.row.updated_at - a.row.updated_at);
  const result = [];
  const seen = new Set();
  let remaining = 900;
  for (const { row, key } of scored) {
    if (result.length === 3) break;
    if ((!row.own && own.has(key)) || seen.has(key) || row.content.length > remaining) continue;
    remaining -= row.content.length;
    seen.add(key);
    result.push(row);
  }
  return result;
}
module.exports = { memoryFilter, cleanMemory, personalQuestion, suggestion, topicOf, correctionTargets, selectMemories, rankMemories };
