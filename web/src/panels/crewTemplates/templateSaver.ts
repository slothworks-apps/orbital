import type { CrewTemplate } from '@orbital/shared/crew'
import { draftProblem, type CrewDraft } from './logic'

/** Long enough that a word being typed is one write. */
export const SAVE_DELAY_MS = 600

export interface SaverHost {
  create: (draft: CrewDraft) => Promise<CrewTemplate>
  update: (id: number, draft: CrewDraft) => Promise<CrewTemplate>
  onSaved: (template: CrewTemplate) => void
  onFailed: (err: unknown) => void
}

/**
 * Saves a template as it is edited (86f THE EDITOR has no Save). One write
 * at a time: a new template must have its id before it is written again, and
 * an older draft must never land over a newer one.
 */
export class TemplateSaver {
  private id: number | null
  private draft: CrewDraft
  private readonly host: SaverHost
  private written: string
  private timer: ReturnType<typeof setTimeout> | undefined
  private running: Promise<void> | null = null

  constructor(id: number | null, draft: CrewDraft, host: SaverHost) {
    this.id = id
    this.draft = draft
    this.host = host
    this.written = JSON.stringify(draft)
  }

  /** Something typed is not on the server. */
  get dirty(): boolean {
    return JSON.stringify(this.draft) !== this.written
  }

  change(draft: CrewDraft): void {
    this.draft = draft
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), SAVE_DELAY_MS)
  }

  /** Writes what is waiting now. A draft that cannot be saved stays `dirty`, and so does a refused one. */
  flush(): Promise<void> {
    clearTimeout(this.timer)
    this.running ??= this.write().finally(() => {
      this.running = null
    })
    return this.running
  }

  private async write(): Promise<void> {
    while (this.dirty && draftProblem(this.draft) === null) {
      const { draft } = this
      try {
        const saved = this.id === null ? await this.host.create(draft) : await this.host.update(this.id, draft)
        this.id = saved.id
        this.written = JSON.stringify(draft)
        this.host.onSaved(saved)
      } catch (err) {
        this.host.onFailed(err)
        return
      }
    }
  }
}
