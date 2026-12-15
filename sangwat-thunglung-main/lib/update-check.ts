// Phones keep a browser tab open for days and show the old copy of the app from memory.
// This checks the website for a newer build: when the app has just been opened it reloads straight away;
// when the user comes back to an open tab it only offers the update (so nothing being typed is lost).

export const BUILD_ID = process.env.NEXT_PUBLIC_BUILD_ID ?? 'dev'

export async function latestBuild(): Promise<string | null> {
  if (BUILD_ID === 'dev') return null
  try {
    const r = await fetch(`${process.env.NEXT_PUBLIC_BASE_PATH ?? ''}/version.json?t=${Date.now()}`, { cache: 'no-store' })
    if (!r.ok) return null
    const { id } = await r.json()
    return typeof id === 'string' && id !== BUILD_ID ? id : null
  } catch { return null }
}

/** reload to the newer build, at most once per build (no reload loop if the server is briefly out of step) */
export function reloadTo(id: string) {
  try {
    if (sessionStorage.getItem('sw-reloaded-for') === id) return false
    sessionStorage.setItem('sw-reloaded-for', id)
  } catch {}
  window.location.reload()
  return true
}
