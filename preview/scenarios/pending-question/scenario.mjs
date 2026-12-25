/** A structured question delivered through the real relay session page. */

export default async function setup({ fakeDsh, preview }) {
  const view = preview.readJson('fixtures/view.json')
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
  return {
    targets: [{ label: '打开待回答会话', path: `/s/${link.token}` }],
  }
}
