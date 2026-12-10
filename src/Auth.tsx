import { useState } from 'react'
import { supabase } from './lib/store'

export function Auth() {
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const [err, setErr] = useState('')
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
        <p>Check your email for the sign-in link.</p>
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
