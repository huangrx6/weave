// Only tools backed by the built-in browser or desktop service can own the
// inline stage. In particular browser_external and similarly named MCP tools
// must never borrow a preview of the in-app browser.
const actions: Record<string, string> = {
  browser_open: '打开网页', browser_navigate: '切换页面', browser_tabs: '管理标签页',
  browser_snapshot: '读取页面结构', browser_screenshot: '截取网页画面', browser_click: '点击网页元素',
  browser_hover: '悬停网页元素', browser_type: '填写网页表单', browser_select: '选择网页选项',
  browser_wait: '等待网页响应', browser_press: '发送网页按键', browser_scroll: '滚动网页',
  browser_network: '查看网络请求', browser_console: '查看控制台', browser_inspect: '检查网页元素',
  browser_batch: '批量操作网页', browser_drag: '拖动网页元素', browser_viewport: '调整浏览区域',
  browser_discover_fields: '查找表单字段', browser_extract: '提取网页内容', browser_extract_pages: '提取多页内容',
  browser_dialog: '处理网页对话框', browser_highlight: '标记网页元素', browser_evaluate: '运行网页脚本',
  browser_download: '处理下载', browser_cdp: '调试网页', browser_ask_user: '请求接管网页',
  desktop_status: '检查电脑操控权限', desktop_apps: '查看应用列表', desktop_windows: '查看窗口列表',
  desktop_launch: '打开应用', desktop_act: '操作应用控件', desktop_snapshot: '读取窗口结构',
  desktop_screenshot: '截取窗口画面', desktop_click: '点击应用控件', desktop_type: '输入文本',
  desktop_scroll: '滚动窗口', desktop_drag: '拖动窗口中的元素', desktop_hotkey: '发送快捷键',
};

export function interactionAction(name: string) {
  return Object.hasOwn(actions, name) ? actions[name] : undefined;
}

type InteractionTool = {
  id: string;
  name: string;
  status?: 'completed' | 'running' | 'failed' | 'incomplete';
  image?: string;
};

export type InteractionOwner = { ownerKey: string; turnId: string };

// An automated re-read often follows the user's actual interaction. Keep
// the last two meaningful actions in the heading, preserving their order.
const observations = new Set([
  'browser_snapshot', 'browser_screenshot', 'browser_wait', 'desktop_snapshot', 'desktop_screenshot',
]);

/** Derive the stage target and the compact heading from the same ordered
 * tool calls. Never put raw arguments, URLs or output into a folded reply. */
export function interactionHistory(tools: readonly InteractionTool[]) {
  const calls: { id: string; kind: 'browser' | 'desktop' }[] = [];
  let last: InteractionTool | undefined;
  let thumbnail: string | undefined;
  const labels = new Set<string>();
  const done: string[] = [];
  for (const tool of tools) {
    const action = interactionAction(tool.name);
    if (!action) continue;
    const kind = tool.name.startsWith('browser_') ? 'browser' : 'desktop';
    labels.add(kind === 'browser' ? '应用内浏览器' : '电脑操控');
    calls.push({ id: tool.id, kind });
    // Reuse only an explicit, successful browser screenshot from this answer.
    // Desktop captures and live preview frames stay out of the closed journal.
    if (tool.name === 'browser_screenshot' && tool.status === 'completed'
        && tool.image?.startsWith('data:image/')) thumbnail = tool.image;
    if (tool.status === 'completed' && !observations.has(tool.name) && action !== done.at(-1)) done.push(action);
    last = tool;
  }
  if (!last) return;
  const verb = interactionAction(last.name);
  const title = last.status === 'failed' ? verb + '失败'
    : last.status === 'completed' ? '已' + (done.slice(-2).join('并') || verb) : verb + ' · 未确认结果';
  return { calls, title, source: [...labels].join(' · '), thumbnail };
}
