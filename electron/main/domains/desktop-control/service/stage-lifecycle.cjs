const { AsyncLocalStorage } = require('node:async_hooks');
const { setTimeout: delay } = require('node:timers/promises');

function failure(code, message) {
  return Object.assign(new Error(message), { code });
}

function createDesktopStageLifecycle({ release, onClose }) {
  const scope = new AsyncLocalStorage();
  const runs = new Map();
  const owners = new Map();
  const manualWindows = new Map();
  let serial = Promise.resolve();
  let generation = 0;

  // The native helper has one virtual display. Keep restoration in order with
  // stage requests already in flight, including requests whose reply was lost.
  function enqueue(work) {
    const pending = serial.then(work);
    serial = pending.catch(() => {});
    return pending;
  }

  function assertOpen(run) {
    if (run?.closed) throw Object.assign(new Error('此轮桌面操作已结束。'), { code: 'desktop_run_ended' });
  }

  const current = () => scope.getStore()?.run;
  const signal = () => scope.getStore()?.signal;

  function assertRunning(windowId) {
    const run = current();
    assertOpen(run);
    if (run?.control === 'stopped') throw failure('desktop_stopped', '用户已停止本轮电脑操控。');
    signal()?.throwIfAborted();
    if (manualWindows.has(Number(windowId))) {
      throw failure('desktop_manual_control', '此窗口正在由用户操作。请等待用户交回控制权。');
    }
  }

  async function wait(ms) {
    assertRunning();
    if (!signal()) return new Promise(resolve => setTimeout(resolve, ms));
    try { await delay(ms, undefined, { signal: signal() }); }
    finally { assertRunning(); }
  }

  function restore(run) {
    return enqueue(async () => {
      for (const [windowId, borrowers] of owners) {
        if (!borrowers.delete(run) || borrowers.size) continue;
        owners.delete(windowId);
        const options = { windowId, focus: false, teardownIfEmpty: true };
        let result;
        try {
          result = await release(options);
        } catch {
          // An acknowledgement can be lost. Restoring a window is idempotent.
          try { result = await release(options); }
          catch (error) {
            try {
              require('../../logs/index.cjs').getAppLogger().warn('desktop-control', 'desktop_control.window_restore_failed', 'Failed to restore background window', {
                meta: { windowId },
                err: error,
              });
            } catch { /* best effort */ }
          }
        }
        if (result?.reason === 'window_geometry_changed') {
          try {
            require('../../logs/index.cjs').getAppLogger().warn('desktop-control', 'desktop_control.window_geometry_changed', 'Background window geometry changed on restore', {
              meta: { windowId },
            });
          } catch { /* best effort */ }
        }
      }
    });
  }

  function unlock(run) {
    if (manualWindows.get(run.preview?.windowId) === run) manualWindows.delete(run.preview.windowId);
    run.pause?.resolve();
    run.pause = undefined;
  }

  function finish(run) {
    if (run.closed) return run.cleanup;
    run.closed = true;
    runs.delete(run.sessionId);
    run.controller.abort(failure('desktop_run_ended', '此轮桌面操作已结束。'));
    unlock(run);
    // Durable observers are synchronous. Keep IPC and native work off the commit line.
    queueMicrotask(() => {
      run.observation?.detach();
      onClose(run.sessionId, run.id);
    });
    run.cleanup = restore(run);
    return run.cleanup;
  }

  function attach(sessionId, observe) {
    const run = {
      sessionId, id: String(++generation), closed: false,
      controller: new AbortController(), pending: new Set(), control: 'running',
    };
    runs.set(sessionId, run);
    let latest;
    function changed(live) {
      if (!live?.run || live.run.afterRun) finish(run);
      else if (run.first == null) run.first = live.run.first;
      else if (live.run.first != null && live.run.first !== run.first) finish(run);
    }
    run.ready = Promise.resolve().then(() => observe({
      advance(call) {
        latest = call.value;
        changed(latest);
      },
      end() { return finish(run); },
    })).then(observation => {
      run.observation = observation;
      if (run.closed) { observation?.detach(); return; }
      run.first = observation?.value?.run?.first;
      changed(latest || observation?.value);
    }).catch(error => {
      finish(run);
      throw error;
    });
    return run;
  }

  async function withRun(sessionId, observe, work, signal, toolCallId) {
    signal?.throwIfAborted();
    const run = runs.get(sessionId) || attach(sessionId, observe);
    await run.ready;
    assertOpen(run);
    signal?.throwIfAborted();
    // A cancelled native request may still complete. Invalidate its scope
    // immediately; restoration is queued behind the native acknowledgement.
    const abort = () => { finish(run); };
    signal?.addEventListener('abort', abort, { once: true });
    // Keep the signal of the original invocation. A queued or interrupted input
    // must never become valid again when the user gives the window back.
    const context = { run, signal: run.controller.signal, toolCallId };
    try { return await scope.run(context, work); }
    finally {
      // Hold the Durable turn, but let the underlying commands settle so that
      // a takeover can be acknowledged independently of the user's response.
      if (toolCallId != null && run.pause) await run.pause.promise;
      signal?.removeEventListener('abort', abort);
    }
  }

  function command(work, { observe = false } = {}) {
    return async (query = {}, ...args) => {
      const run = current();
      assertRunning(query.windowId);
      if (!run) return work(query, ...args);
      if (!observe && run.needsObservation) {
        throw failure('desktop_observation_required', '用户已交回窗口。请先用 desktop_screenshot 或 desktop_snapshot 重新查看此窗口，勿重放旧动作。');
      }
      const pending = Promise.resolve().then(() => {
        assertRunning(query.windowId);
        return work(query, ...args);
      });
      run.pending.add(pending);
      try {
        const result = await pending;
        if (result?.failedStep?.code === 'desktop_action_outcome_unknown') run.unknown = true;
        assertRunning(query.windowId);
        if (observe && run.needsObservation === Number(result?.windowId)) run.needsObservation = undefined;
        return result;
      } catch (error) {
        if ([error?.code, error?.cause?.code].includes('desktop_action_outcome_unknown')) run.unknown = true;
        assertRunning(query.windowId);
        throw error;
      } finally {
        run.pending.delete(pending);
      }
    };
  }

  function find(query) {
    const run = [...runs.values()].find(item => item.id === query.runId);
    if (!run || run.preview?.sessionId !== query.sessionId || !run.preview) {
      throw failure('desktop_run_ended', '此轮桌面操作已结束。');
    }
    if (run.preview.windowId !== Number(query.windowId) ||
        run.preview.appName !== query.appName || run.preview.bundleId !== query.bundleId) {
      throw failure('desktop_window_mismatch', '当前操作窗口已变化。');
    }
    return run;
  }

  async function handoff(run, action, verify, notify) {
    const id = run.preview.windowId;
    const stop = action === 'stop';
    const take = action === 'take';
    if (stop && run.control === 'stopped') return;
    if (!stop && !((take && run.control === 'running') || (action === 'resume' && run.control === 'manual'))) {
      throw failure('desktop_handoff_conflict', '窗口控制状态已变化，请重试。');
    }
    if (take && (manualWindows.has(id) || [...(owners.get(id) || [])].some(owner => owner !== run) ||
        [...runs.values()].some(other => other !== run && other.preview?.windowId === id && other.pending.size))) {
      throw failure('desktop_window_busy', '其他会话正在操作此窗口。');
    }
    if (take) {
      manualWindows.set(id, run);
      run.pause = Promise.withResolvers();
    }
    // A stop may supersede a takeover or resume awaiting native acknowledgement.
    const transition = run.transition = {};
    function check() {
      assertOpen(run);
      if (run.transition !== transition) throw failure('desktop_handoff_conflict', '控制权已变化。');
    }
    if (stop || take) {
      run.control = 'taking';
      run.controller.abort(failure('desktop_interrupted', '用户已中断本次操作。部分动作可能已经生效，请先重新观察窗口，勿重放旧批次。'));
      notify(run);
    }
    try {
      await Promise.allSettled([...run.pending]);
      check();
      if (stop) {
        await restore(run);
      } else {
        if (run.unknown) throw failure('desktop_action_outcome_unknown', '未收到操作回执，无法确认控制权。请停止并核对窗口。');
        await verify(check);
      }
      check();
      if (stop) {
        run.control = 'stopped';
        unlock(run);
      } else if (take) {
        run.control = 'manual';
      } else {
        run.needsObservation = id;
        run.popupObservation = undefined;
        run.axSnapshots?.clear();
        run.controller = new AbortController();
        run.control = 'running';
        unlock(run);
      }
      notify(run);
    } catch (error) {
      if (!run.closed && run.transition === transition) {
        run.control = action === 'resume' ? 'manual' : 'uncertain';
        notify(run, error);
      }
      throw error;
    }
  }

  function stage(work, options) {
    const run = current();
    return enqueue(async () => {
      assertRunning(options.windowId);
      const id = Number(options.windowId);
      let borrowers = owners.get(id);
      if (!borrowers) owners.set(id, borrowers = new Set());
      // Session-less explicit stage requests own their window until an explicit release.
      // A failed move may still have taken effect. A bound popup click,
      // however, never moves its parent and can only borrow an existing stage.
      const alreadyBorrowed = borrowers.has(run);
      const inPlace = options.actions?.length === 1 && options.actions[0].popupWindowId != null;
      if (!inPlace) borrowers.add(run);
      try {
        const result = await work(run ? { ...options, signal: signal() } : options);
        if (result?.staged === true) borrowers.add(run);
        if (result?.staged === false && !alreadyBorrowed) borrowers.delete(run);
        return result;
      } finally {
        if (!borrowers.size) owners.delete(id);
      }
    });
  }

  function releaseExplicitly(options) {
    return enqueue(async () => {
      if (current()) assertRunning(options.windowId);
      const result = await release(options);
      owners.delete(Number(options.windowId));
      return result;
    });
  }

  return {
    withRun, stage, releaseExplicitly, current, command, handoff, find, assertRunning, wait, signal,
    toolCallId: () => scope.getStore()?.toolCallId,
    active: () => [...runs.values()],
  };
}

module.exports = { createDesktopStageLifecycle };
