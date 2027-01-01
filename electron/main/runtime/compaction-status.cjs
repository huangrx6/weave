'use strict';

// A task leaving pi.live can mean a cancellation, a no-op, or a summary
// waiting for the next write boundary. Only a placed summary is a success.
async function compactionStatus(runtime, conversationId, taskId, waitMs = 0) {
  const { storage, harness } = runtime;
  async function read(context) {
    const task = waitMs ? await harness.waitForTask(taskId, context) : await storage.task(taskId, context);
    if (task?.conversationId !== conversationId || task.kind !== 'pi.compaction' || task.state.status !== 'terminal') {
      return 'pending';
    }
    const { outcome } = task.state;
    if (outcome.status === 'aborted') return 'cancelled';
    if (outcome.status !== 'completed') return 'failed';
    if (!outcome.result) return 'pending';
    if (outcome.result.entryId != null) return 'completed';
    const write = outcome.result.submissionId;
    if (write == null) return 'skipped';
    const receipt = waitMs
      ? await (await harness.submission(write, context))?.wait(context)
      : await storage.submission(write, context);
    if (receipt?.conversationId !== conversationId || receipt.type !== 'write') return 'pending';
    if (receipt.status === 'done') return 'completed';
    if (receipt.status !== 'unanswered') return 'pending';
    return receipt.reason === 'stale' ? 'skipped' : receipt.reason === 'aborted' ? 'cancelled' : 'failed';
  }

  let timer;
  try {
    if (!waitMs) return await read(runtime.context);
    const { withAbortSignal } = await import('@earendil-works/chord/context');
    const controller = new AbortController();
    // Limit only this observation, never the user's compaction task.
    const deadline = new Promise(resolve => {
      timer = setTimeout(() => {
        resolve('pending');
        controller.abort();
      }, waitMs);
    });
    return await Promise.race([deadline, read(withAbortSignal(controller.signal, runtime.context))]);
  } catch {
    // The runtime may have closed or the receipt may have been reclaimed.
    return 'pending';
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { compactionStatus };
