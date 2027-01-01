'use strict';

const messages = {
  scope: ['空间不符', 'reopen'],
  invalidated: ['来源失效', 'reselect'],
  version: ['版本变化，请重新预览', 'preview'],
  forbidden: ['权限不足', 'checkAccess'],
  range: ['范围无效', 'reselect'],
  model: ['模型不支持独立请求或所选材料', 'changeModel'],
  limit: ['超过上限，请减少材料', 'reduce'],
  conflict: ['修订冲突，请核对最新内容', 'reload'],
  unknown: ['结果待确认，重复发送可能再次计费', 'inspect'],
};

class BoardError extends Error {
  constructor(code, itemId) {
    const [message, action] = messages[code];
    super(message);
    this.code = code;
    this.action = action;
    if (typeof itemId === 'string' && itemId.length <= 256 && !/[\/\\\p{Cc}]/u.test(itemId)) this.itemId = itemId;
  }
}

function fail(code, itemId) {
  throw new BoardError(code, itemId);
}

function problem(error) {
  // Never forward the provider's exception, stack or filesystem details.
  const { code, action, message, itemId } = error instanceof BoardError ? error : new BoardError('unknown');
  return { code, action, message, ...(itemId && { itemId }) };
}

function identifier(value, code = 'range') {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /[\/\\\p{Cc}]/u.test(value)) fail(code);
  return value;
}

module.exports = { BoardError, fail, problem, identifier };
