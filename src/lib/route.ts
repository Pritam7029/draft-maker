/** Hash routes: `#/` = projects homepage, `#/p/<id>` = editor for that project. */
export const projectFromHash = () => location.hash.match(/^#\/p\/([\w-]+)/)?.[1] ?? null
/** `#/p/<id>?v` opens exactly that version; without `?v` the project opens on its newest version. */
export const versionHash = (id: string) => `#/p/${id}?v`
export const isVersionHash = () => /^#\/p\/[\w-]+\?v/.test(location.hash)
export const openProject = (id: string | null) => { location.hash = id ? `#/p/${id}` : '#/' }
export const isBackupsHash = () => location.hash.startsWith('#/backups')
export const openBackups = (projectId?: string | null) => { location.hash = projectId ? `#/backups?p=${projectId}` : '#/backups' }
