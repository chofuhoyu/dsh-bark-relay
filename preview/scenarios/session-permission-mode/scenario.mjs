/**
 * A live remote session with the permission catalog and current preset. The
 * real relay server and session page render the composer selector; only the
 * DSH side is faked.
 */

export default async function setup({ fakeDsh, preview }) {
  const view = {
    sessionId: 'session-permission-preview',
    title: '审查模式预览',
    revision: 1,
    running: false,
    streamingText: '',
    streamingReasoningText: '',
    messages: [
      { id: 'preview-user-1', seq: 1, time: Date.now() - 90_000, role: 'user', blocks: [{ type: 'text', text: '帮我检查这个工作区的构建脚本。' }] },
      { id: 'preview-assistant-1', seq: 2, time: Date.now() - 60_000, role: 'assistant', blocks: [{ type: 'text', text: '好的，我先查看构建脚本，再按需要修改。' }] },
    ],
    queue: [],
    todos: [],
    stats: {},
    pending: [],
    hasMore: false,
    oldestSeq: 1,
    permission: {
      current: 'workspace-write',
      defaultPreset: 'workspace-write',
      options: [
        { value: 'read-only', name: '仅只读' },
        { value: 'workspace-write', name: '工作区可写' },
        { value: 'danger-full-access', name: '完全访问' },
        { value: 'auto', name: '自动审查' },
      ],
    },
  }
  fakeDsh.setView(view)
  fakeDsh.setCatalog({
    ...fakeDsh.catalog,
    workspaces: [{
      id: 'preview-workspace',
      title: '预览工作区',
      path: '/preview/workspace',
      sessions: [{
        sessionId: view.sessionId,
        title: view.title,
        updatedAt: Date.now(),
        running: false,
        blank: false,
        agentAvailable: true,
      }],
    }],
  })
  const link = await fakeDsh.ensureLink(view.sessionId, view.title)
  preview.log(`open /s/${link.token}`)
  return {
    targets: [{ label: '打开带审查模式的会话', path: `/s/${link.token}` }],
  }
}
