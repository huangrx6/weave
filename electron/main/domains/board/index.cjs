'use strict';

const { createBoardService } = require('./service.cjs');
const { registerBoardIpc, bindBoardDelivery } = require('./ipc.cjs');
const { migrateBoardV1, boardComments, installBoardComments } = require('../../core/db/board-v1.cjs');
const { blocksHash } = require('./sources.cjs');

// Migrations and offline source reads do not need Electron or a model runtime.
function createBoardDurableExecutor(options) {
  return require('./durable-executor.cjs').createBoardDurableExecutor(options);
}

module.exports = {
  ...require('./desktop.cjs'),
  createBoardService, registerBoardIpc, bindBoardDelivery, createBoardDurableExecutor,
  migrateBoardV1, boardComments, installBoardComments, blocksHash,
};
