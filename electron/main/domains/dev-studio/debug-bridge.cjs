const readline = require('node:readline');

// The adapter owns stdout exclusively. Application stdout/stderr stay in the
// ordinary log stream. Never forward an arbitrary adapter payload through IPC.
function bridge({ child, encode, resolve, points, update, report, log, receiveClasspath }) {
  let stopped = false;
  child.stderr.setEncoding('utf8').on('data', log);
  const events = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.stdin.on('error', error => { if (!stopped && error.code !== 'EPIPE') report(error.message); });
  function write(command) {
    if (!stopped && child.stdin.writable) child.stdin.write(command + '\n');
  }
  events.on('line', line => {
    if (stopped) return;
    try {
      const packet = JSON.parse(line);
      if (Object.hasOwn(packet, 'javaClasspath')) return receiveClasspath?.(packet.javaClasspath);
      if (packet.message) return report(String(packet.message));
      if (packet.verified) {
        update({ verified: packet.verified.flatMap(({ path, line }) => {
          const source = resolve(path);
          return points.filter(p => p.path === source && p.line === line);
        }) });
      } else if (packet.paused === false) {
        update({ paused: false, stack: [], variables: [], frameIndex: 0 });
      } else if (packet.paused === true) {
        const stack = packet.stack.slice(0, 40).map(frame => ({
          name: String(frame.name).slice(0, 144),
          path: resolve(frame.path) || '',
          line: Number.isSafeInteger(frame.line) && frame.line > 0 ? frame.line : 1,
        }));
        update({ paused: true, stack, variables: packet.variables, capture: packet.capture,
          frameIndex: Number.isSafeInteger(packet.frameIndex) ? packet.frameIndex : 0 });
      }
    } catch { report('调试器返回了无法识别的事件。'); }
  });
  function change(next) {
    points = next;
    write(encode(next));
  }
  change(points);
  return {
    change,
    control(action, index) { write(action === 'frame' || action === 'capture-entry' ? action + ' ' + index : action); },
    close() {
      stopped = true;
      events.close();
      if (child.stdin.writable) child.stdin.end('close\n');
    },
  };
}

module.exports = { bridge };
