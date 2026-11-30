import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'

export class GhError extends Error { status: number; constructor(m: string, status = 0) { super(m); this.status = status } }
// The override exists for tests.
const API = process.env.WL_GITHUB_API || 'https://api.github.com'
export const FILE = 'watch-later-backup.json'

/** An app opened from the Finder does not get the shell's PATH, so look in the usual places. */
export const ghPath = () => (process.env.WL_GH ? [process.env.WL_GH] : ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/opt/local/bin/gh']).find((p) => existsSync(p)) ?? null
export function ghToken() {
  const p = ghPath()
  if (!p) return Promise.reject(new GhError('The GitHub CLI is not installed'))
  return new Promise<string>((res, rej) => execFile(p, ['auth', 'token', '--hostname', 'github.com'], { timeout: 10000 }, (e, out) => (e || !out.trim() ? rej(new GhError('The GitHub CLI is not signed in. Run “gh auth login” in Terminal.', 401)) : res(out.trim()))))
}
const enc = (s: string) => encodeURIComponent(s)
const NAME = /^[\w.-]{1,100}$/

export class GitHub {
  private token: string
  constructor(token: string) { this.token = token }
  private async send(method: string, path: string, body?: unknown, accept = 'application/vnd.github+json') {
    let r: Response
    try {
      r = await fetch(API + path, { method, signal: AbortSignal.timeout(30000), headers: { Authorization: `Bearer ${this.token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Watch-Later', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    } catch { throw new GhError('GitHub could not be reached') }
    if (r.ok) return r
    const j: any = await r.json().catch(() => null), msg = j?.message ? String(j.message) : ''
    if (r.status === 401) throw new GhError('GitHub did not accept the sign-in. Connect again.', 401)
    if (r.status === 403 && /rate limit/i.test(msg)) throw new GhError('GitHub asked us to slow down. Try again later.', 403)
    throw new GhError(msg ? `GitHub: ${msg}${j?.errors?.[0]?.message ? ` (${j.errors[0].message})` : ''}` : `GitHub returned an error (${r.status})`, r.status)
  }
  private async json<T = any>(method: string, path: string, body?: unknown): Promise<T> { return (await this.send(method, path, body)).json() as Promise<T> }
  async login(): Promise<string> { return (await this.json('GET', '/user')).login }
  async owners(): Promise<string[]> {
    const [login, orgs] = await Promise.all([this.login(), this.json<any[]>('GET', '/user/orgs?per_page=100').catch(() => [])])
    return [login, ...orgs.map((o) => o.login)]
  }
  /** Repositories under `owner` this sign-in can write to, most recently updated first. */
  async repos(owner: string): Promise<string[]> {
    const login = await this.login(), out: string[] = []
    for (let page = 1; page <= 5; page++) {
      const path = owner.toLowerCase() === login.toLowerCase() ? `/user/repos?affiliation=owner&sort=updated&per_page=100&page=${page}` : `/orgs/${enc(owner)}/repos?type=all&sort=updated&per_page=100&page=${page}`
      const r = await this.json<any[]>('GET', path)
      out.push(...r.filter((x) => x.permissions?.push !== false && !x.archived).map((x) => x.name))
      if (r.length < 100) break
    }
    return out
  }
  private base(owner: string, repo: string) {
    if (!NAME.test(owner) || !NAME.test(repo)) throw new GhError('Use letters, numbers, dots, dashes and underscores for the names')
    return `/repos/${enc(owner)}/${enc(repo)}`
  }
  /** Personal data never goes to a repository others can read. Returns false when it does not exist yet. */
  private async check(owner: string, repo: string) {
    try {
      const r = await this.json('GET', this.base(owner, repo))
      if (r.private !== true) throw new GhError(`${owner}/${repo} is public. Watch Later only saves to private repositories.`)
      if (r.permissions && r.permissions.push === false) throw new GhError(`This sign-in cannot write to ${owner}/${repo}`)
      return true
    } catch (e) { if (e instanceof GhError && e.status === 404) return false; throw e }
  }
  async read(owner: string, repo: string): Promise<string | null> {
    if (!(await this.check(owner, repo))) return null
    try { return await (await this.send('GET', `${this.base(owner, repo)}/contents/${FILE}`, undefined, 'application/vnd.github.raw+json')).text() }
    catch (e) { if (e instanceof GhError && (e.status === 404 || e.status === 409)) return null; throw e }
  }
  /** Writes the backup file, first creating the repository (private) if needed. */
  async write(owner: string, repo: string, content: string, message: string): Promise<string> {
    let created = false
    if (!(await this.check(owner, repo))) {
      const mine = owner.toLowerCase() === (await this.login()).toLowerCase()
      const r = await this.json('POST', mine ? '/user/repos' : `/orgs/${enc(owner)}/repos`, { name: repo, private: true, auto_init: true, description: 'Watch Later library backups' })
      if (r.private !== true) throw new GhError('GitHub did not make that repository private, so it will not be used')
      created = true
    }
    const path = `${this.base(owner, repo)}/contents/${FILE}`
    for (let attempt = 0; ; attempt++) {
      try {
        let sha: string | undefined
        try { sha = (await this.json('GET', path)).sha } catch (e) { if (!(e instanceof GhError) || e.status !== 404) throw e }
        const r = await this.json('PUT', path, { message, content: Buffer.from(content).toString('base64'), ...(sha ? { sha } : {}) })
        return r.content?.html_url ?? `https://github.com/${owner}/${repo}`
      } catch (e) {
        // A new repository takes a moment to be ready; someone else writing in between means start again from theirs.
        if (!(e instanceof GhError) || attempt >= 4 || !((created && (e.status === 404 || e.status === 409)) || e.status === 409)) throw e
        await new Promise((r) => setTimeout(r, 1000))
      }
    }
  }
}
