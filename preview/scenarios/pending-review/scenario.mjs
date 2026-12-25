/**
 * Pending auto-review approval shown through the real relay session page.
 * The DSH side is a protocol stand-in; the relay, its session cache and the
 * review card remain the production implementation.
 */

export default async function setup({ fakeDsh, preview }) {
  const view = preview.readJson('fixtures/view.json')
  const pending = view.pending[0]
  pending.createdAt = Date.now()
  fakeDsh.setView(view)
  fakeDsh.on('session.review.annotations', async () => ({
    view: pending.review.annotations,
  }))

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
    targets: [{ label: '打开自动审查会话', path: `/s/${link.token}` }],
  }
}
