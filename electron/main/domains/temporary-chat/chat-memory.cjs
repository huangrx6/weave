'use strict';

const { randomUUID, createHash } = require('node:crypto');

// This store lives in one local user's Studio DB. Project memories, role
// instructions and raw transcripts are deliberately not part of its read path.
const policy = () => require('../team/index.cjs').teamMemoryPolicy;
const normalized = text => text.normalize('NFKC').trim().replace(/^(?:请)?(?:记住|记一下|以后|今后)[,，:\s]*/u, '')
  .replace(/[\s。!！]+/gu, '').toLowerCase();
const personalData = /(?:\d[\s-]?){10,}|[\w.+-]+@[\w-]+(?:\.[\w-]+)+|身份证|银行卡|家庭住址|手机号|社保号|护照号|信用卡|\b(?:pin|otp|passphrase)\b/iu;
const fingerprint = text => createHash('sha256').update(normalized(text)).digest('hex');
const MAX_ACTIVE = 200;
const MAX_SUGGESTIONS = 24;
const STYLE = 'writing-style';

// “这次也按上次的格式” can use a preference without creating one. Treat
// instructions about saving separately from instructions about reading.
const oneOff = /这次|本次|仅限|这回|这一次|临时|暂时|this (?:time|turn) only/iu;
const declineSave = /(?:别|不(?:要|用|必|需(?:要)?)?|请勿|无需|禁止)(?:再)?(?:保存|存储|记录|记住|记下|写入)|do(?:n't| not) (?:remember|save)/iu;
const inquiry = /[?？]|(?:吗|么|呢)[。！!\s]*$|是否|是不是|^记住的/u;
const declineRecall = /(?:不(?:要|必|用|需(?:要)?)?|别|无需|请勿|禁止)(?:再)?(?:参考|记忆|(?:使用|读取?|加载|调用|调取|引用|用|按|沿用|套用)[^，,。！？!?；;\r\n]{0,12}(?:记忆|偏好|以前|过去|以往|之前|上次|旧的))/u;
const disregardPreferences = /(?:忽略|暂停|关闭|禁用|清空|删除).{0,12}(?:记忆|偏好)|忘掉|忘记/u;
const currentInputOnly = /只(?:根据|依据|看|用|参考|按)(?:这次|本次|当前|本轮)(?:的)?(?:材料|内容|消息|附件)/u;

function skipRecall(text) {
  if (declineRecall.test(text) || disregardPreferences.test(text) || currentInputOnly.test(text)) return true;
  if (/(?:do(?:n't| not)|never) (?:use|read|recall|access).{0,18}(?:memor(?:y|ies)|preferences)|forget (?:this|that)/iu.test(text)) return true;
  return oneOff.test(text) && !inquiry.test(text) && /改成|改为|改用|换成|换个格式|(?:写|说|答)(?:得)?[长短]一?[点些]/u.test(text);
}

function state(db, botId) {
  return db.prepare('SELECT revision, paused FROM weave_chat_memory_settings WHERE bot_id=?').get(botId)
    || { revision: 0, paused: 0 };
}

function bump(db, botId) {
  db.prepare(`INSERT INTO weave_chat_memory_settings(bot_id, revision) VALUES (?, 1)
    ON CONFLICT(bot_id) DO UPDATE SET revision=revision+1`).run(botId);
}

function rowsFor(db, botId) {
  return db.prepare(`SELECT * FROM weave_chat_memories WHERE bot_id=? AND status!='ignored'
    ORDER BY updated_at DESC, rowid DESC`).all(botId);
}

function verifiedSource(studio, botId, chatId) {
  const row = typeof chatId === 'string' && studio.getTemporaryChat(chatId);
  if (!row || row.botMissing || row.botId !== botId) throw new Error('找不到属于这个 Bot 的聊天');
}

function item(row) {
  const sources = JSON.parse(row.sources_json);
  const last = sources.at(-1);
  return {
    id: row.id, text: row.content, updatedAt: row.updated_at,
    ...(row.topic === STYLE && { style: true }),
    ...(last?.chatId && { sourceChatId: last.chatId, sourceRequestId: last.requestId }),
    ...(sources.length > 1 && { multipleSources: true }),
    ...(row.previous_json && { canUndo: true }),
  };
}

function view(db, botId, chatId, receiptRequestId) {
  const { revision, paused } = state(db, botId);
  const allowed = policy().memoryFilter(db);
  const rows = rowsFor(db, botId).filter(row => allowed(row.content));
  const active = new Map(rows.filter(row => row.status === 'active').map(row => [row.id, row]));
  const suggestions = [];
  for (const row of rows) {
    if (row.status !== 'suggested') continue;
    const old = active.get(row.replaces);
    if (row.replaces && !old) continue;
    suggestions.push({ ...item(row), ...(old && { replaces: { id: old.id, text: old.content } }) });
  }
  const receipts = [];
  const hasHistory = Boolean(db.prepare('SELECT 1 FROM weave_chat_memory_history WHERE bot_id=? LIMIT 1').get(botId));
  if (chatId) {
    // Only an explicitly opened answer may expose retired text. The transcript
    // needs the counts, and recall() must never consult this table.
    const historical = hasHistory && receiptRequestId && db.prepare(`SELECT content FROM weave_chat_memory_history
      WHERE bot_id=? AND chat_id=? AND memory_id=? AND revision=?`);
    const refs = db.prepare(`SELECT request_id, versions_json FROM weave_chat_memory_receipts
      WHERE chat_id=? AND versions_json!='[]'`).all(chatId);
    for (const { request_id: requestId, versions_json: versions } of refs) {
      receipts.push({ requestId, items: JSON.parse(versions).map(({ id, revision }) => {
        const row = active.get(id);
        if (row?.revision === revision) return { id, text: row.content };
        if (historical && requestId === receiptRequestId) {
          const past = historical.get(botId, chatId, id, revision);
          if (past && allowed(past.content)) return { id, text: past.content, historical: true };
          if (past) return { id, hidden: true };
        }
        return { id };
      }) });
    }
  }
  return { botId, revision, paused: Boolean(paused), items: Array.from(active.values(), item), suggestions, receipts, hasHistory };
}

function clean(db, text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value || value.length > 500) throw new Error('请输入 1 到 500 个字符的记忆');
  if (personalData.test(value) || !policy().memoryFilter(db)(value)) {
    throw new Error('请去掉敏感信息、授权指令或不可见字符后重试');
  }
  return value;
}

// Sharing a subject like “周报” alone never authorizes a replacement. Even for
// a clear match the user previews the two versions before choosing to replace.
function category(text) {
  const matches = [
    ['length', /(?:\d|[一二三四五六七八九十百千万两])\s*(?:个?字|词|words?\b)/iu],
    ['structure', /(?:分成?|按|共|列出).{0,60}(?:段|栏|部分|板块|章节)|(?:周报|日报).{0,10}(?:结构|分段)/u],
    ['language', /(?:用|说|改成|改为)\s*(?:中文|英文|英语|日语|汉语)|\breply in\b/iu],
  ].filter(([, pattern]) => pattern.test(text));
  const subject = text.match(/周报|日报|月报|年报|邮件|简历|文章/u)?.[0] || '';
  // A heading or section rule can share a sentence with a single word limit.
  if (matches.length === 2 && matches[0][0] === 'length' && matches[1][0] === 'structure'
      && text.match(/\d+\s*字/gu)?.length === 1) return subject + ':length';
  if (matches.length !== 1) return '';
  return subject + ':' + matches[0][0];
}

function containsWeeklyFacts(text) {
  if (!/本周|这周/u.test(text)) return false;
  // “本周小结” can be a recurring heading. Only exempt literal headings
  // in a format request, never the actual activity following that heading.
  if (!/开头|结尾|首行|标题|单独写|分成|分为|分段|格式|栏目|结构|板块/u.test(text)) return true;
  const remainder = text.replace(/(?:本周|这周)(?:工作)?(?:小结|总结|概览|成果|进展|重点|完成情况)(?=[，,、。.!！\s]|$)/gu, '');
  return /本周|这周|上线|发布|交付了|新增了|完成了|修复了|签约|试用/u.test(remainder);
}

function replacementText(target, text) {
  // For a mixed note keep the rest of its format intact. Only propose a
  // numeric substitution with an unambiguous matching unit and bound.
  if (!target || !/开头|结尾|标题|单独写|分成?|结构|栏目|板块|部分/u.test(target.content)) return text;
  const next = /^(?:以后|今后|更正|纠正)?(?:周报)?(?:请)?(?:改成|改为|控制在|限制为)\s*(\d+)\s*字(以内|左右|以上)?$/u.exec(text);
  const [previous, extra] = target.content.matchAll(/(\d+)\s*字(以内|左右|以上)?/gu);
  if (!next || !previous || extra || next[2] !== previous[2]) return text;
  const offset = previous.index;
  return target.content.slice(0, offset) + next[1] + target.content.slice(offset + previous[1].length);
}

function correction(rows, text) {
  const key = category(text);
  if (!key) return;
  const [subject, dimension] = key.split(':');
  const candidates = rows.filter(row => {
    if (row.status !== 'active' || row.topic === STYLE) return false;
    const [oldSubject, oldDimension] = category(row.content).split(':');
    return dimension === oldDimension && (!subject || !oldSubject || oldSubject === subject);
  });
  if (candidates.length === 1) return candidates[0];
}

function add(db, botId, status, content, sources, replaces = null, topic = policy().topicOf(content)) {
  db.prepare(`INSERT INTO weave_chat_memories
    (id, bot_id, status, content, topic, revision, sources_json, previous_json, replaces, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), botId, status, content, topic,
    randomUUID(), JSON.stringify(sources), status === 'active' ? 'null' : null, replaces, Date.now());
}

function preferenceStatement(text, allowed) {
  if (!text || text.length > 500 || personalData.test(text) || containsWeeklyFacts(text)
    || oneOff.test(text) || inquiry.test(text) || declineSave.test(text) || skipRecall(text)
    || /先别|请勿|示例|\x60|\[|\]|[；;]/u.test(text)) return '';
  const raw = policy().suggestion(text.trim(), allowed);
  return /(?:今天|明天|项目|仓库|客户|邮箱)/u.test(raw) ? '' : raw;
}

// Compare only complete, unambiguous word limits. Extra wording can carry a
// separate preference, and the same limit for a different document is useful.
function samePreference(a, b, sameTarget = false) {
  const left = normalized(a);
  const right = normalized(b);
  if (left === right) return true;
  const limit = /^(?:写)?(周报|日报|月报|年报|邮件|简历|文章)?(?:请)?(?:改成|改为|控制在|限制为)?(\d+字(?:以内|左右|以上)?)$/u;
  const first = limit.exec(left);
  const second = limit.exec(right);
  return Boolean(first && second && first[2] === second[2] &&
    (first[1] === second[1] || (sameTarget && (!first[1] || !second[1]))));
}

// Only the successful, explicit user turn can propose a preference. This is
// never called when history is opened, a model retries or a tool emits text.
function suggest(studio, { botId, chatId, requestId, text }) {
  if (!botId) return false;
  const db = studio.db;
  if (state(db, botId).paused) return false;
  const allowed = policy().memoryFilter(db);
  const raw = preferenceStatement(text, allowed);
  if (!raw) return false;
  verifiedSource(studio, botId, chatId);
  const rows = rowsFor(db, botId);
  const target = correction(rows, raw);
  const value = replacementText(target, raw);
  if (!allowed(value)) return false;
  if (rows.some(row => samePreference(row.content, value, target && (row === target || row.replaces === target.id)))) return false;
  if (db.prepare("SELECT 1 FROM weave_chat_memories WHERE bot_id=? AND status='ignored' AND content=?")
    .get(botId, fingerprint(value))) return false;
  if (rows.filter(row => row.status === 'suggested').length >= MAX_SUGGESTIONS) return false;
  return studio.transaction(() => {
    bump(db, botId);
    add(db, botId, 'suggested', value, [{ chatId, requestId }], target?.id);
    return true;
  });
}

function previous(row) {
  return { content: row.content, topic: row.topic, sources_json: row.sources_json, revision: row.revision };
}

// Copy on retirement, once per chat and exact version, inside the mutation
// transaction. This also covers pre-v74 receipts whose original is still live.
function retainHistory(db, botId, id = null) {
  db.prepare(`INSERT OR IGNORE INTO weave_chat_memory_history(bot_id, chat_id, memory_id, revision, content)
    SELECT m.bot_id, c.id, m.id, m.revision, m.content
    FROM weave_temporary_chats c JOIN weave_chat_memory_receipts r ON r.chat_id=c.id
    JOIN json_each(r.versions_json) v
    JOIN weave_chat_memories m ON m.bot_id=c.bot_id AND m.id=json_extract(v.value,'$.id')
      AND m.revision=json_extract(v.value,'$.revision')
    WHERE c.bot_id=? AND c.bot_missing=0 AND c.group_json IS NULL
      AND m.status='active' AND (? IS NULL OR m.id=?)`).run(botId, id, id);
}

function update(db, botId, id, data, undo) {
  retainHistory(db, botId, id);
  db.prepare(`UPDATE weave_chat_memories SET content=?, topic=?, sources_json=?, revision=?,
    previous_json=?, updated_at=? WHERE bot_id=? AND id=?`).run(data.content, data.topic, data.sources_json,
    data.revision, undo, Date.now(), botId, id);
}

function forget(db, botId, id, keepHistory = false) {
  if (keepHistory) retainHistory(db, botId, id);
  else db.prepare('DELETE FROM weave_chat_memory_history WHERE bot_id=? AND memory_id=?').run(botId, id);
  db.prepare('DELETE FROM weave_chat_memories WHERE bot_id=? AND (id=? OR replaces=?)').run(botId, id, id);
}

function save(db, request, rows, target, suggestion) {
  const { botId, chatId, sourceRequestId } = request;
  const content = clean(db, request.text === undefined ? suggestion?.content : request.text);
  if (request.style && (!sourceRequestId || suggestion || target)) throw new Error('请从原回答中选择写法');
  if (suggestion && request.text !== undefined && correction(rows, content)?.id !== target?.id) {
    throw new Error('修改后对应的记忆已变化，请检查原记忆或单独添加');
  }
  let sources = [];
  if (suggestion) sources = JSON.parse(suggestion.sources_json);
  else if (sourceRequestId !== undefined) {
    if (!chatId || typeof sourceRequestId !== 'string' || !db.prepare(
      'SELECT 1 FROM weave_chat_memory_receipts WHERE chat_id=? AND request_id=?',
    ).get(chatId, sourceRequestId)) throw new Error('找不到这条记忆的原始消息');
    sources = [{ chatId, requestId: sourceRequestId }];
  }
  const active = rows.filter(row => row.status === 'active');
  const existing = active.find(row => normalized(row.content) === normalized(content));
  if (target && existing && target.id !== existing.id) throw new Error('已有相同的记忆，请合并或修改后重试');
  if (existing) {
    const ids = new Set(sources.map(source => source.chatId));
    const retained = JSON.parse(existing.sources_json).filter(source => !ids.has(source.chatId));
    if (sources.length && !retained.length && existing.sources_json === '[]') retained.push({});
    const merged = JSON.stringify([...retained, ...sources]);
    if (sources.length && existing.sources_json !== merged) {
      db.prepare('UPDATE weave_chat_memories SET sources_json=?, previous_json=NULL WHERE bot_id=? AND id=?')
        .run(merged, botId, existing.id);
    }
  } else if (target) {
    // An explicit edit made outside a transcript keeps its original provenance.
    if (suggestion && /\d+\s*字/u.test(content)
      && content.replace(/\d+(?=\s*字)/u, '') === target.content.replace(/\d+(?=\s*字)/u, '')) {
      // The old format still contributes to a note whose limit alone changed.
      const old = JSON.parse(target.sources_json);
      const ids = new Set(sources.map(ref => ref.chatId));
      sources = [...(old.length ? old.filter(ref => !ids.has(ref.chatId)) : [{}]), ...sources];
    }
    update(db, botId, target.id, {
      content, topic: target.topic === STYLE ? STYLE : policy().topicOf(content) || target.topic,
      sources_json: sources.length ? JSON.stringify(sources) : target.sources_json, revision: randomUUID(),
    }, JSON.stringify(previous(target)));
    db.prepare('DELETE FROM weave_chat_memories WHERE bot_id=? AND replaces=?').run(botId, target.id);
  } else {
    if (active.length >= MAX_ACTIVE) throw new Error('聊天记忆已满，请先整理旧记忆');
    add(db, botId, 'active', content, sources, null, request.style ? STYLE : undefined);
  }
  for (const row of rows) {
    if (row.status === 'suggested' && (row.id === suggestion?.id || samePreference(row.content, content))) {
      forget(db, botId, row.id);
    }
  }
}

function mutate(db, request) {
  const { botId, id, action } = request;
  const current = state(db, botId);
  if (current.revision !== request.revision) throw new Error('记忆有更新，请刷新后再确认');
  bump(db, botId);
  if (action === 'pause') {
    if (typeof request.paused !== 'boolean') throw new Error('记忆开关无效');
    db.prepare('UPDATE weave_chat_memory_settings SET paused=? WHERE bot_id=?').run(Number(request.paused), botId);
    return;
  }
  if (action === 'clearHistory') {
    db.prepare('DELETE FROM weave_chat_memory_history WHERE bot_id=?').run(botId);
    return;
  }
  if (action === 'clear') {
    if (request.keepHistory === true) retainHistory(db, botId);
    else db.prepare('DELETE FROM weave_chat_memory_history WHERE bot_id=?').run(botId);
    db.prepare('DELETE FROM weave_chat_memories WHERE bot_id=?').run(botId);
    return;
  }
  const rows = rowsFor(db, botId);
  if (action === 'save' && id === undefined) return save(db, request, rows);
  const row = rows.find(candidate => candidate.id === id);
  if (!row) throw new Error('记忆已变更，请刷新后再试');
  if (row.status === 'suggested') {
    if (action === 'ignore') {
      db.prepare(`UPDATE OR IGNORE weave_chat_memories SET status='ignored', content=?, topic='',
        sources_json='[]', replaces=NULL WHERE bot_id=? AND id=?`).run(fingerprint(row.content), botId, id);
      db.prepare("DELETE FROM weave_chat_memories WHERE bot_id=? AND id=? AND status='suggested'").run(botId, id);
      return;
    }
    if (action === 'accept') {
      if (current.paused) throw new Error('请先恢复使用记忆');
      const target = rows.find(old => old.status === 'active' && old.id === row.replaces);
      if (row.replaces && !target) throw new Error('原记忆已变更，请重新核对');
      return save(db, request, rows, target, row);
    }
  } else {
    if (action === 'forget') return forget(db, botId, id, request.keepHistory === true);
    if (action === 'save') return save(db, request, rows, row);
    if (action === 'undo' && row.previous_json) {
      const old = JSON.parse(row.previous_json);
      if (!old) return forget(db, botId, id, true);
      clean(db, old.content);
      if (rows.some(candidate => candidate.status === 'active' && candidate.content === old.content)) {
        throw new Error('旧版记忆已存在');
      }
      db.prepare('DELETE FROM weave_chat_memories WHERE bot_id=? AND replaces=?').run(botId, id);
      return update(db, botId, id, old, null);
    }
  }
  throw new Error('这条记忆不支持此操作');
}

function chatMemory(studio, request) {
  const { botId, chatId } = request || {};
  if (typeof botId !== 'string' || !botId || botId.trim() !== botId || !require('../team/index.cjs').getTeamBot(botId)) {
    throw new Error('找不到这个 Bot');
  }
  if (chatId !== undefined) verifiedSource(studio, botId, chatId);
  if (request.action && request.action !== 'read') studio.transaction(() => {
    mutate(studio.db, request);
    // Two conversations can each propose a different limit before either
    // proposal is accepted. Recompute the remaining previews on confirmation.
    if (['save', 'accept', 'undo'].includes(request.action)) {
      const rows = rowsFor(studio.db, botId);
      for (const row of rows) {
        if (row.status !== 'suggested') continue;
        const target = correction(rows, row.content)?.id || null;
        if (target !== row.replaces) {
          studio.db.prepare('UPDATE weave_chat_memories SET replaces=? WHERE bot_id=? AND id=?').run(target, botId, row.id);
        }
      }
    }
  });
  return view(studio.db, botId, chatId, request.receiptRequestId);
}

// Called inside the chat-deletion transaction. Drop all suggestions and undo
// snapshots tied to this source, while preserving independently saved notes.
function detachSource(db, { id, botId }, forgetMemories) {
  if (!botId) return;
  let changed = false;
  for (const row of rowsFor(db, botId)) {
    const sources = JSON.parse(row.sources_json);
    const retained = sources.filter(source => source.chatId !== id);
    const prior = JSON.parse(row.previous_json);
    const discardUndo = prior && JSON.parse(prior.sources_json).some(source => source.chatId === id);
    if (sources.length === retained.length && !discardUndo) continue;
    changed = true;
    if (!retained.length && sources.length && (row.status === 'suggested' || forgetMemories)) {
      forget(db, botId, row.id);
    } else {
      if (retained.length && retained.length < sources.length && !retained.some(source => !source.chatId)) retained.unshift({});
      db.prepare('UPDATE weave_chat_memories SET sources_json=?, previous_json=NULL WHERE bot_id=? AND id=?')
        .run(JSON.stringify(retained), botId, row.id);
    }
  }
  if (changed) bump(db, botId);
}

// The first provider request fixes the versions for the whole turn. Tool
// continuations may drop paused, edited or forgotten versions but not add new
// ones. Only stable, opaque ids are ever persisted in the receipt.
function recall(studio, { chatId, requestId, botId, text, botName = '' }) {
  verifiedSource(studio, botId, chatId);
  const db = studio.db;
  if (!text || state(db, botId).paused || skipRecall(text)) return [];
  const { memoryFilter, rankMemories } = policy();
  const allowed = memoryFilter(db);
  const rows = rowsFor(db, botId).filter(row => row.status === 'active' && allowed(row.content));
  const receipt = db.prepare('SELECT versions_json FROM weave_chat_memory_receipts WHERE chat_id=? AND request_id=?')
    .get(chatId, requestId);
  if (receipt) return JSON.parse(receipt.versions_json).flatMap(version =>
    rows.filter(row => row.id === version.id && row.revision === version.revision));
  // A question about the old limit can mention exactly the same units as a
  // change. Only suppress an old value for an actual preference statement.
  const statement = preferenceStatement(text, allowed);
  const revised = statement && correction(rows, statement);
  // Keep role hints and both ends of a pasted document inside rankMemories'
  // 1,600-character window. Opt-outs above always inspect the full message.
  const report = /周报|日报|月报|报告/u.exec(botName)?.[0];
  const hints = [report, /这周|本周|上周|下周/u.test(text) && '周报']
    .filter(Boolean).join(' ');
  const budget = 1600 - hints.length - 1;
  const head = Math.floor(budget / 2);
  const tail = budget - head - 1;
  const sample = text.length <= budget ? text : text.slice(0, head) + ' ' + text.slice(-tail);
  const question = hints + ' ' + sample;
  const writing = /写法|文风|措辞|语气|格式|周报|日报|月报|年报|汇报|报告|总结|邮件|文章|简历|文案|写一|撰写|改写|润色/u.test(sample)
    || (report && /整理|照旧|照常|沿用|这周|本周|下周|本月/u.test(sample));
  return rankMemories(rows.filter(row => row !== revised && (row.topic !== STYLE || writing)).map(row => ({
    ...row, own: true, shared: false,
    writingStyle: row.topic === STYLE,
    topic: row.topic || (report && /^:(?:length|structure)$/.test(category(row.content)) ? 'report' : ''),
  })), question, allowed);
}

function receipt(studio, { botId, chatId, requestId }, rows) {
  verifiedSource(studio, botId, chatId);
  const versions = rows.map(({ id, revision }) => ({ id, revision }));
  studio.db.prepare(`INSERT OR IGNORE INTO weave_chat_memory_receipts(chat_id, request_id, versions_json)
    VALUES (?, ?, ?)`).run(chatId, requestId, JSON.stringify(versions));
}

module.exports = { chatMemory, detachSource, suggest, recall, receipt };
