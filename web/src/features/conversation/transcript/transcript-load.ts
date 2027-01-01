/** 会话切换和消息回读都只请求最近八轮，避免把全部历史加载到渲染进程。 */
export async function loadTranscriptWindow(loadPage: Window['piApi']['conversationPage'], id: string) {
  const page = await loadPage({ id, turnLimit: 8 });
  if (!page) return undefined;
  return {
    ...page,
    page: page.page ?? { hasOlder: false },
    messageStart: page.messageStart ?? page.messages[0]?.sourceIndex ?? 0,
  };
}
