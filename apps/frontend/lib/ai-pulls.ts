// A model download as the server reports it, and finding the one for a model by its whole name and tag.

export interface PullProgress { model: string; state: 'running' | 'done' | 'failed'; status: string; percent: number | null; completedBytes: number; totalBytes: number; error: string | null }

/** The one pull in a list that is for this model, matching the whole name with its tag (llama3.2:3b is not llama3.2:1b). */
export function pullFor(pulls: PullProgress[], modelId: string): PullProgress | undefined {
  const canon = (m: string) => (m.includes(':') ? m : `${m}:latest`).toLowerCase()
  return pulls.find(p => canon(p.model) === canon(modelId))
}
