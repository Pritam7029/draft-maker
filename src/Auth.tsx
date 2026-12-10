import { useState } from 'react'
import { supabase } from './lib/store'

export function Auth() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [err, setErr] = useState(() => {
    // Supabase puts link errors (expired / already used) in the URL hash
    const h = new URLSearchParams(window.location.hash.slice(1))
    const e = h.get('error_description')
    if (e) history.replaceState(null, '', window.location.pathname)
    return e ? `${e.replace(/\+/g, ' ')}. Request a new link below.` : ''
  })
  const send = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    const { error } = await supabase!.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: window.location.origin },
    })
    if (error) setErr(error.message)
    else setSent(true)
  }
  return (
    <div className="auth">
      <h1>Draft Maker</h1>
      {sent ? (
        <>
          <p>Check your email for the sign-in link and open it in this browser.</p>
          <p className="muted">Only the newest link works.</p>
          <button onClick={() => setSent(false)}>Use a different email</button>
        </>
      ) : (
        <form onSubmit={send}>
          <input type="email" required placeholder="you@email.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit">Send magic link</button>
          {err && <p className="err">{err}</p>}
        </form>
      )}
    </div>
  )
}
