// Only the port is configurable. Never take a renderer origin from the environment.
function devServer(value = process.env.WEAVE_DEV_PORT ?? '5180') {
  const port = Number(value);
  if (!/^\d+$/.test(String(value)) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('开发端口必须是 1 到 65535 之间的整数（--port 或 WEAVE_DEV_PORT）');
  }
  const host = '127.0.0.1';
  return { host, port, origin: `http://${host}:${port}`, wsOrigin: `ws://${host}:${port}` };
}

module.exports = { devServer };
