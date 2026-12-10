import { useState } from 'react'
import type { Member } from './lib/types'

const COLORS = ['#7c8cff', '#7fd69b', '#f0b86e', '#f07178', '#6fc7e0', '#c792ea', '#e0a3c8', '#b5c76f']
export const memberColor = (m: Member) => m.color || COLORS[[...m.id].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length]
export const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('') || '?'

export function Avatar({ m, size = 26 }: { m: Member; size?: number }) {
  return <span className="avatar" title={m.name} style={{ width: size, height: size, fontSize: size * 0.4, background: memberColor(m) }}>{initials(m.name)}</span>
}

function MemberForm({ init, onSave, onCancel }: { init?: Member; onSave(name: string, role: string): void; onCancel(): void }) {
  const [name, setName] = useState(init?.name ?? '')
  const [role, setRole] = useState(init?.role ?? '')
  return (
    <form className="member-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim(), role.trim()) }}>
      <input autoFocus placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <input placeholder="Role (e.g. Editor, Writer)" value={role} onChange={(e) => setRole(e.target.value)} />
      <div className="row"><button type="button" onClick={onCancel}>Cancel</button><button className="primary" disabled={!name.trim()}>Save</button></div>
    </form>
  )
}

/** Team sidebar on the homepage. Clicking a member filters the projects list. */
export function TeamPanel({ members, counts, filter, setFilter, onSave, onDelete }: {
  members: Member[]
  counts: Record<string, number>
  filter: string | null
  setFilter(id: string | null): void
  onSave(m: Member): void
  onDelete(m: Member): void
}) {
  const [editing, setEditing] = useState<string | null>(null) // member id or 'new'
  return (
    <aside className="team">
      <h2>Team <span className="muted">{members.length}</span><span className="spacer" />
        {editing !== 'new' && <button className="ghost" onClick={() => setEditing('new')}>+ Add</button>}
      </h2>
      {editing === 'new' && <MemberForm onCancel={() => setEditing(null)} onSave={(name, role) => {
        onSave({ id: crypto.randomUUID(), name, role: role || null, created_at: new Date().toISOString() }); setEditing(null)
      }} />}
      {members.length === 0 && editing !== 'new' && <p className="muted small">No team members yet. Add people to assign them projects.</p>}
      {members.map((m) => editing === m.id ? (
        <MemberForm key={m.id} init={m} onCancel={() => setEditing(null)} onSave={(name, role) => { onSave({ ...m, name, role: role || null }); setEditing(null) }} />
      ) : (
        <div key={m.id} className={'member' + (filter === m.id ? ' on' : '')} onClick={() => setFilter(filter === m.id ? null : m.id)} title="Show this person's projects">
          <Avatar m={m} />
          <div className="member-txt"><span>{m.name}</span><span className="muted small">{m.role || 'Team member'}</span></div>
          <span className="muted small" title="Projects in progress">{counts[m.id] ?? 0}</span>
          <span className="member-act" onClick={(e) => e.stopPropagation()}>
            <button className="ghost" onClick={() => setEditing(m.id)}>Edit</button>
            <button className="ghost danger" onClick={() => onDelete(m)}>Remove</button>
          </span>
        </div>
      ))}
    </aside>
  )
}
