import type {
  GroundingMetadata,
  GroundingSupport as GoogleGroundingSupport,
} from "@google/genai"
import type { GroundingSupport, WebSearchSource } from "../types"

export class GoogleWebGrounding {
  readonly sources: WebSearchSource[] = []
  supports: GroundingSupport[] = []
  private readonly sourceByUri = new Map<string, number>()
  private readonly sourceIndexByChunk: (number | null)[] = []
  private readonly rawSupports: GoogleGroundingSupport[] = []

  append(metadata?: GroundingMetadata) {
    if (
      !metadata?.groundingChunks?.length &&
      !metadata?.groundingSupports?.length
    ) {
      return
    }

    // Google numbers all chunks across the stream, including non-web chunks.
    for (const { web } of metadata.groundingChunks ?? []) {
      let sourceIndex: number | undefined
      if (web?.uri) {
        sourceIndex = this.sourceByUri.get(web.uri)
        if (sourceIndex === undefined) {
          sourceIndex = this.sources.length
          this.sourceByUri.set(web.uri, sourceIndex)
          this.sources.push({
            uri: web.uri,
            title: web.title ?? web.uri,
            searchQuery: metadata.webSearchQueries?.[0],
          })
        }
      }
      this.sourceIndexByChunk.push(sourceIndex ?? null)
    }

    this.rawSupports.push(...(metadata.groundingSupports ?? []))
    // A later chunk can supply the source for an earlier support.
    this.supports = this.rawSupports.map(
      ({ segment, groundingChunkIndices }) => {
        const indices = new Set<number>()
        let complete = true
        for (const chunkIndex of groundingChunkIndices ?? []) {
          const sourceIndex = this.sourceIndexByChunk[chunkIndex]
          if (sourceIndex === undefined) {
            complete = false
          } else if (sourceIndex !== null) {
            indices.add(sourceIndex)
          }
        }
        return {
          segment: complete ? segment : undefined,
          groundingChunkIndices: [...indices],
        }
      },
    )
  }
}
