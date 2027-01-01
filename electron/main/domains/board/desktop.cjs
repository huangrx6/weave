'use strict';

const { createBoardService } = require('./service.cjs');
const { registerBoardIpc } = require('./ipc.cjs');
const { fail, identifier } = require('./errors.cjs');

let desktop;

function createDesktopBoards(db, team, executor) {
  const port = team.createBoardSourcePort(db);
  const service = createBoardService({ db, executor, ...port });
  const indexed = new Set();
  const dirty = new Map();
  let timer;

  function refresh(roomId, threadId) {
    const scope = port.resolveRoom({ roomId });
    if (!scope) {
      if (indexed.delete(roomId)) void service.clearRoom(roomId);
      return;
    }
    service.synchronize(roomId, port.project(roomId, threadId), threadId);
    indexed.add(roomId);
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    for (const [roomId, ids] of dirty) {
      dirty.delete(roomId);
      try {
        if (ids.size === 1) refresh(roomId, ids.values().next().value);
        else refresh(roomId);
      } catch (error) {
        indexed.delete(roomId);
        console.warn('[board] 来源索引更新失败', error.code || error.name);
      }
    }
  }

  // Do not project every room or every token at startup. Only rooms with
  // materialized sources need deletion reconciliation across a crash.
  const persisted = db.prepare('SELECT room_id FROM weave_boards UNION SELECT room_id FROM weave_board_source_state');
  function sweep() {
    for (const { room_id: id } of persisted.all()) {
      if (!port.resolveRoom({ roomId: id })) {
        indexed.delete(id);
        dirty.delete(id);
        void service.clearRoom(id);
      }
    }
  }
  sweep();
  const unsubscribe = team.onTeamStateChanged(({ id, streaming, deleted }) => {
    if (!id) return;
    if (deleted) return sweep();
    const roomId = indexed.has(id) ? id : port.roomOfThread(id);
    if (!roomId) return;
    if (!indexed.has(roomId)) {
      if (streaming) return;
      if (!db.prepare('SELECT 1 FROM weave_board_source_state WHERE room_id=?').get(roomId)) return;
      // A previously materialized room can have a round removed before
      // this window ever views it. Invalidate its retained quotations too.
      refresh(roomId);
      return;
    }
    if (!dirty.has(roomId)) dirty.set(roomId, new Set());
    dirty.get(roomId).add(id);
    // The team owner persists public stream text periodically. Coalesce
    // multiple token events into a bounded refresh of the changed threads.
    timer ??= setTimeout(flush, streaming ? 350 : 100);
  });
  return {
    service, sweep,
    prepare(method, input) {
      const roomId = identifier(input?.roomId, 'scope');
      if (dirty.has(roomId)) flush();
      if (!indexed.has(roomId)) refresh(roomId);
      return service;
    },
    async close() {
      unsubscribe();
      clearTimeout(timer);
      await executor.close?.();
    },
  };
}

function startWorkspaceBoards() {
  if (desktop) return desktop;
  const { getStudioDatabase } = require('../../core/studio-db.cjs');
  const { createBoardDurableExecutor } = require('./durable-executor.cjs');
  desktop = createDesktopBoards(getStudioDatabase().db, require('../team/index.cjs'), createBoardDurableExecutor());
  void desktop.service.recover().catch(error => console.warn('[board] 恢复失败', error.code || error.name));
  return desktop;
}

function registerDesktopBoardIpc(waitForStartup) {
  const { getWindow } = require('../../core/state.cjs');
  return registerBoardIpc({
    async validateFollowUp(draft) {
      const issue = await require('../team/index.cjs').checkBoardFollowUp(draft);
      if (issue) fail(issue, draft.target.recipientId);
    },
    async ready(method, input) {
      await waitForStartup();
      return startWorkspaceBoards().prepare(method, input);
    },
    resolveContext(event) {
      const win = getWindow();
      if (!win || win.isDestroyed() || win.webContents !== event.sender || event.sender.isDestroyed() ||
          !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return null;
      // The single primary workbench gets the same viewport after a restart.
      return { actor: 'owner', windowId: 'workbench' };
    },
  });
}

// Never copy conversation bodies into Team event payloads. The authorized
// immutable handoff is resolved again on each actual run, including retries
// and questions which waited for a scheduler slot or an app restart.
async function resolveBoardFollowUp({ roomId, recipientId, messageId, boardId, handoffId, digest }) {
  const service = startWorkspaceBoards().prepare('resolveHandoff', { roomId });
  const client = service.client({ actor: 'owner', windowId: 'workbench' });
  const current = await client.resolveHandoff({ roomId, boardId, handoffId });
  if (!current.followUp || current.digest !== digest || current.target.kind !== 'message' ||
      current.target.recipientId !== recipientId || current.receipt?.messageId !== messageId) {
    throw new Error('画板引用已变化，请重新预览后发送。');
  }
  return current;
}

module.exports = {
  registerDesktopBoardIpc, startWorkspaceBoards, createDesktopBoards, resolveBoardFollowUp,
  sweepWorkspaceBoards: () => desktop?.sweep(),
  shutdownWorkspaceBoards: () => desktop?.close(),
};
