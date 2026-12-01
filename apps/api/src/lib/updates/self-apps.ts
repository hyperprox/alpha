// =============================================================================
//  HyperProx — Updates: apps that may be updated inside HyperProx's own container
//
//  A run never updates the apps inside the guest HyperProx itself runs in: stopping or recreating something there can
//  take the API down mid-job. An app whose update touches only its own service (never HyperProx's program, its database
//  or its front door) is safe: it is a separate process, and the run keeps going while it is replaced. Ollama is the
//  one so far: HyperProx's optional local AI is a Docker container of the compose project beside the API.
// =============================================================================

export const SELF_SAFE_APPS: ReadonlySet<string> = new Set(['ollama'])

export const selfMayUpdate = (provider: string): boolean => SELF_SAFE_APPS.has(provider)
