export interface Script {
  id: string
  title: string
  html: string
  file_path?: string | null
  /** Project status shown on the homepage. Missing = in progress. */
  status?: 'in_progress' | 'done'
  /** Team member this project is assigned to. */
  assignee_id?: string | null
  /** Versions: version 1 is the project itself; later versions are their own rows pointing at it. */
  parent_id?: string | null
  version_no?: number
  /** Name on the version's tab. Missing = "Version <version_no>". */
  version_name?: string | null
  created_at: string
  updated_at: string
}

export interface Reply {
  id: string
  body: string
  author?: string
  created_at: string
}

export interface Comment {
  id: string
  script_id: string
  quote: string
  body: string
  author?: string
  resolved: boolean
  replies: Reply[]
  created_at: string
}

export interface Member {
  id: string
  name: string
  role?: string | null
  color?: string | null
  created_at: string
}
