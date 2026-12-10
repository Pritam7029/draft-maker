export interface Script {
  id: string
  title: string
  html: string
  file_path?: string | null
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
