/** Hash routes: `#/` = projects homepage, `#/p/<id>` = editor for that project. */
export const projectFromHash = () => location.hash.match(/^#\/p\/([\w-]+)/)?.[1] ?? null
export const openProject = (id: string | null) => { location.hash = id ? `#/p/${id}` : '#/' }
