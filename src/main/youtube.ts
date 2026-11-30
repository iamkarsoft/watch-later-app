import { shell } from 'electron'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:http'

/**
 * YouTube auto-like with your own Google OAuth client. Sign-in returns to a fixed local address,
 * which a "Desktop app" client accepts as is; a "Web application" client needs it added once.
 */
export const REDIRECT_PORT = 47823
export const REDIRECT = `http://127.0.0.1:${REDIRECT_PORT}/callback`
const SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl'
const API = process.env.WL_YT_API || 'https://www.googleapis.com/youtube/v3'
const TOKEN = process.env.WL_GOOGLE_TOKEN || 'https://oauth2.googleapis.com/token'

export interface Store { client(): { id: string; secret: string } | null; refresh(): string | null; setRefresh(t: string | null): void }
export class AuthError extends Error {}

export class YouTube {
  private s: Store
  private access: { token: string; until: number } | null = null
  private pending: Server | null = null
  constructor(s: Store) { this.s = s }

  async connect(): Promise<void> {
    const c = this.s.client()
    if (!c) throw new Error('Enter your OAuth client ID and secret first')
    this.pending?.close()
    const verifier = randomBytes(32).toString('base64url'), state = randomBytes(16).toString('hex')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    const code = await new Promise<string>((res, rej) => {
      const page = (msg: string) => `<!doctype html><meta charset=utf-8><title>Watch Later</title><body style="font:15px -apple-system;display:grid;place-items:center;height:90vh;color:#333"><p>${msg}</p>`
      const srv = this.pending = createServer((req, out) => {
        const u = new URL(req.url ?? '/', REDIRECT)
        if (u.pathname !== '/callback') { out.writeHead(404).end(); return }
        const err = u.searchParams.get('error'), got = u.searchParams.get('code')
        out.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        if (u.searchParams.get('state') !== state) { out.end(page('That sign-in link is out of date. Try again from Watch Later.')); return }
        out.end(page(got ? 'YouTube is connected. You can close this tab and go back to Watch Later.' : 'Sign-in was cancelled. You can close this tab.'))
        finish()
        if (got) res(got); else rej(new Error(err === 'access_denied' ? 'Sign-in was cancelled' : `Google said: ${err ?? 'no code'}`))
      })
      const timer = setTimeout(() => { finish(); rej(new Error('Sign-in timed out')) }, 5 * 60000)
      const finish = () => { clearTimeout(timer); srv.close(); if (this.pending === srv) this.pending = null }
      srv.on('error', (e: any) => { finish(); rej(new Error(e?.code === 'EADDRINUSE' ? `Port ${REDIRECT_PORT} is in use, so sign-in cannot finish. Quit whatever uses it and try again.` : String(e?.message ?? e))) })
      srv.listen(REDIRECT_PORT, '127.0.0.1', () => {
        const a = new URL('https://accounts.google.com/o/oauth2/v2/auth')
        for (const [k, v] of Object.entries({ client_id: c.id, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256' })) a.searchParams.set(k, v)
        shell.openExternal(a.toString())
      })
    })
    const t = await this.token({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier })
    if (!t.refresh_token) throw new Error('Google did not return a refresh token. Remove Watch Later’s access in your Google account and connect again.')
    this.s.setRefresh(t.refresh_token)
    this.access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 }
  }
  disconnect() { this.s.setRefresh(null); this.access = null }
  connected() { return !!this.s.refresh() && !!this.s.client() }

  private async token(params: Record<string, string>) {
    const c = this.s.client()
    if (!c) throw new AuthError('No OAuth client')
    let r: Response
    try { r = await fetch(TOKEN, { method: 'POST', signal: AbortSignal.timeout(20000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, ...params }) }) }
    catch { throw new Error('Google could not be reached') }
    const j = await r.json().catch(() => ({}))
    if (!r.ok) {
      const msg = j?.error_description || j?.error || `error ${r.status}`
      // A revoked or expired sign-in, or a changed client: only connecting again helps.
      if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(j?.error)) throw new AuthError(`Google: ${msg}`)
      throw new Error(`Google: ${msg}`)
    }
    return j as { access_token: string; expires_in: number; refresh_token?: string }
  }
  private async accessToken() {
    if (this.access && Date.now() < this.access.until) return this.access.token
    const refresh = this.s.refresh()
    if (!refresh) throw new AuthError('Not connected')
    try {
      const t = await this.token({ grant_type: 'refresh_token', refresh_token: refresh })
      this.access = { token: t.access_token, until: Date.now() + (t.expires_in - 60) * 1000 }
      return t.access_token
    } catch (e) { if (e instanceof AuthError) this.disconnect(); throw e }
  }
  /** Checks the saved sign-in still works; network trouble does not count against it. */
  async check(): Promise<{ connected: boolean; channel: string }> {
    if (!this.connected()) return { connected: false, channel: '' }
    try {
      const token = await this.accessToken()
      const r = await fetch(`${API}/channels?part=snippet&mine=true`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15000) })
      const j = r.ok ? await r.json() : null
      return { connected: true, channel: j?.items?.[0]?.snippet?.title ?? '' }
    } catch (e) { return { connected: !(e instanceof AuthError), channel: '' } }
  }
  async like(videoId: string) {
    const token = await this.accessToken()
    const r = await fetch(`${API}/videos/rate?id=${encodeURIComponent(videoId)}&rating=like`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) })
    if (r.status === 401) { this.disconnect(); throw new AuthError('YouTube did not accept the sign-in') }
    if (!r.ok) { const j = await r.json().catch(() => null); throw new Error(`YouTube: ${j?.error?.message ?? r.status}`) }
  }
}
