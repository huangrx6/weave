/**
 * Electron 启动入口（开发与生产共用）。
 *
 * 作用：
 * - 用安装好的 Electron 二进制打开仓库根目录（package.json 的 main 指向
 *   electron/main/index.cjs），把额外命令行参数透传给 Electron；
 * - 启动前剔除 ELECTRON_RUN_AS_NODE，保证拿到的是真正的桌面窗口；
 * - 把子进程的退出码 / 终止信号原样回传给当前 shell。
 *
 * 运行方式：
 *   pnpm start                                 直接启动
 *   pnpm dev [--port 5181]                     Vite 监听成功后再启动 Electron
 *   node scripts/dev/launch.mjs --inspect=9229       手动附加 Electron 参数
 *
 * 依赖：electron（devDependency）、Node.js 内置的 node:child_process。
 */
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import electron from 'electron';
import { devServer } from '../../electron/main/core/dev-server.cjs';
import { buildComputerUseHelper } from '../build/build-computer-use-helper.mjs';
import { buildWindowZoom } from '../build/build-window-zoom.mjs';

let args = process.argv.slice(2);
let server;
if (args[0] === '--with-vite') {
  try {
    const { values, positionals } = parseArgs({
      args: args.slice(1), options: { port: { type: 'string' } }, allowPositionals: true,
    });
    const { port } = devServer(values.port);
    process.env.WEAVE_DEV_PORT = String(port);
    args = positionals;
    // A TCP probe could accept an unrelated listener before our Vite failed to bind.
    const { createServer } = await import('vite');
    server = await createServer();
    await server.listen();
    server.printUrls();
  } catch (error) {
    console.error('[weave] 开发服务启动失败:', error.message);
    await server?.close();
    process.exit(1);
  }
}

try {
  buildWindowZoom();
} catch (error) {
  console.warn('[window] Using standard resize handling:', error.message);
}

if (process.platform === 'darwin' && process.env.PI_STUDIO_SKIP_COMPUTER_USE_BUILD !== '1') {
  try {
    buildComputerUseHelper({ quiet: false });
  } catch (error) {
    console.warn(
      `[computer-use] Dev helper build skipped: ${error && error.message ? error.message : error}`,
    );
  }
}

// DSH 和部分终端会导出 ELECTRON_RUN_AS_NODE；桌面窗口不能继承它，
// 否则 Electron 会退化成普通 Node 解释器，不会创建 BrowserWindow。
const env = { ...process.env };
if (server) env.PI_STUDIO_DEV = '1';
delete env.ELECTRON_RUN_AS_NODE;

// 参数 '.' 表示当前项目根目录（Electron 会读取其中的 package.json）。
// stdio: 'inherit' 让主进程日志直接输出到终端，便于排查启动问题。
const child = spawn(electron, ['.', ...args], { stdio: 'inherit', env });
const stop = signal => child.kill(signal);
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

child.once('error', error => console.error('[weave] Electron 启动失败:', error.message));
child.once('close', async (code, signal) => {
  process.off('SIGINT', stop);
  process.off('SIGTERM', stop);
  await server?.close();
  // 被信号终止时（例如 Ctrl+C）用同样的信号结束自己，保持退出状态一致；
  // 否则透传子进程退出码，code 为空时按成功处理。
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
