import { ChevronRight } from 'lucide-react';
import type { ChatResourcePreview } from '../../types/chat-types';
import './styles/chat-resource-summary.css';

export function ChatResourceSummary({ preview, label = '已保存的私聊配置' }: {
  preview: ChatResourcePreview;
  label?: string;
}) {
  if (!Array.isArray(preview.tools) || !Array.isArray(preview.mcp)) {
    return <p className="chat-resource-summary" role="status">请重启 Weave 以查看可用能力。</p>;
  }
  const skills = preview.capabilities.filter(item => item.type === 'skill').map(item => item.name);
  return <details className="chat-resource-summary">
    <summary><ChevronRight aria-hidden />{label} · {preview.tools.length} 个工具 · {preview.mcp.length} 个 MCP 工具 · {skills.length} 个技能</summary>
    {preview.reason && <p>{preview.reason}</p>}
    {!preview.reason && !preview.tools.length && !preview.mcp.length &&
      <p>当前没有可调用的工具。请检查所在空间的工具方案和 Bot 的可用范围。</p>}
    {preview.tools.length > 0 && <p>工具 · {preview.tools.join('、')}</p>}
    {preview.mcp.length > 0 && <p>MCP 工具 · {preview.mcp.join('、')}</p>}
    {skills.length > 0 && <p>技能 · {skills.join('、')}</p>}
    {preview.permission && <p>权限 · {preview.permission}</p>}
    {preview.harness && <p>提示词 · {preview.harness}</p>}
  </details>;
}
