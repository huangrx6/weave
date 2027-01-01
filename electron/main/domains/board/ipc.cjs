'use strict';

const { fail, problem } = require('./errors.cjs');

const deliveryBindings = new WeakMap();
function bindBoardDelivery(event, input) {
  const bind = deliveryBindings.get(event.sender);
  if (!bind) fail('forbidden');
  return bind(event, input);
}

const methods = [
  'open', 'changes', 'sources', 'sourceForEvent', 'neighbors', 'readSource', 'edit', 'preview',
  'submit', 'inspect', 'stop', 'previewFollowUp', 'prepareHandoff', 'resolveHandoff',
];

// resolveContext must validate the calling frame and supply the host's actor
// and stable window ID. Never accept either from renderer arguments.
function registerBoardIpc({ service, ready, resolveContext, validateFollowUp, ipcMain = require('electron').ipcMain }) {
  const subscriptions = new Map();
  function release(sender) {
    const holder = subscriptions.get(sender);
    if (!holder) return;
    for (const unsubscribe of holder.rooms.values()) unsubscribe();
    sender.removeListener('destroyed', holder.close);
    sender.removeListener('did-start-navigation', holder.navigate);
    deliveryBindings.delete(sender);
    subscriptions.delete(sender);
  }

  function observe(event, context, client, scope) {
    const { sender } = event;
    let holder = subscriptions.get(sender);
    if (!holder) {
      holder = { rooms: new Map(), close: () => release(sender) };
      subscriptions.set(sender, holder);
      // Mounting a sandboxed diagram or plugin must not unsubscribe the host.
      holder.navigate = (event, _url, _sameDocument, mainFrame) => {
        if ((event?.isMainFrame ?? mainFrame) !== false) release(sender);
      };
      sender.once('destroyed', holder.close);
      sender.on('did-start-navigation', holder.navigate);
    }
    holder.rooms.get(scope.roomId)?.();
    deliveryBindings.set(sender, (currentEvent, input) => {
      const current = resolveContext(currentEvent);
      if (!holder.rooms.has(input.roomId) || !current || current.actor !== context.actor ||
          current.windowId !== context.windowId || sender.isDestroyed()) fail('forbidden');
      return input.recipientId ? service.bindMessage(current, input) : service.bindDelivery(current, input);
    });
    holder.rooms.set(scope.roomId, client.subscribe(scope, data => {
      const current = resolveContext(event);
      if (!sender.isDestroyed() && current?.actor === context.actor && current.windowId === context.windowId) {
        sender.send('pi:board-event', data);
      } else release(sender);
    }));
  }

  for (const method of methods) {
    ipcMain.handle('pi:board-' + method, async (event, input) => {
      try {
        const context = resolveContext(event);
        if (!context?.actor || !context.windowId || event.sender.isDestroyed()) fail('forbidden');
        // New questions must be delivered through Team. Existing paused
        // requests can resume only from their persisted, immutable plan.
        if ((method === 'preview' || method === 'submit') &&
            input?.purpose !== 'explanation' && !input?.resumeFrom) fail('forbidden');
        if (ready) {
          service = await ready(method, input);
          if (resolveContext(event)?.windowId !== context.windowId) fail('forbidden');
        }
        const client = service.client(context);
        const value = await client[method](input);
        if (method === 'previewFollowUp') await validateFollowUp?.(value);
        const current = resolveContext(event);
        if (event.sender.isDestroyed() || current?.actor !== context.actor || current.windowId !== context.windowId) fail('forbidden');
        if (method === 'open') observe(event, context, client, value);
        return { ok: true, value };
      } catch (error) {
        return { ok: false, error: problem(error) };
      }
    });
  }
  return () => {
    for (const sender of subscriptions.keys()) release(sender);
    for (const method of methods) ipcMain.removeHandler('pi:board-' + method);
  };
}

module.exports = { registerBoardIpc, bindBoardDelivery };
