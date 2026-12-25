/**
 * Remote session creation defaults to following the instance. The fake DSH
 * advertises the same catalog shape as the real plugin, including an instance
 * default that differs from the follow choice, so the page must not preselect
 * an explicit permission or model.
 */

export default async function setup({ fakeDsh, preview }) {
  fakeDsh.setCatalog({
    ...fakeDsh.catalog,
    workspaces: [{
      id: 'preview-workspace',
      title: '预览工作区',
      path: '/preview/workspace',
      sessions: [],
    }],
  })
  fakeDsh.setView({
    sessionId: 'session-preview-created',
    title: '新建预览会话',
    revision: 1,
    running: false,
    streamingText: '',
    streamingReasoningText: '',
    messages: [],
    queue: [],
    todos: [],
    stats: {},
    pending: [],
    hasMore: false,
    oldestSeq: null,
    permission: {
      current: 'workspace-write',
      defaultPreset: 'workspace-write',
      options: fakeDsh.catalog.createOptions.permission.options,
    },
  })

  const path = `/new?instance=${encodeURIComponent(fakeDsh.instanceId)}&workspace=preview-workspace`
  preview.log(`open ${path}`)
  return {
    targets: [{ label: '打开远程新建会话', path }],
  }
}
