import { describe, expect, test } from "bun:test"
import { processWebSearchCitations } from "@/api/chat/deepsearch"
import { GeminiAIProvider } from "@/ai/provider/gemini"
import { VertexAiProvider, VertexProvider } from "@/ai/provider/vertex_ai"
import type { VertexAI } from "@google-cloud/vertexai"
import type { GoogleGenAI, GroundingSupport } from "@google/genai"

const source = { title: "Budget", uri: "https://example.org/budget" }

function geminiProvider(stream: () => AsyncIterable<unknown>) {
  const chat = { sendMessageStream: stream }
  const sdk = { chats: { create: () => chat } } as unknown as GoogleGenAI
  return new GeminiAIProvider(sdk)
}

function vertexProvider(stream: () => AsyncIterable<unknown>) {
  const provider = new VertexAiProvider({
    projectId: "test-project",
    region: "us-central1",
    provider: VertexProvider.GOOGLE,
  })
  const chat = { sendMessageStream: async () => ({ stream: stream() }) }
  provider.client = {
    getGenerativeModel: () => ({ startChat: () => chat }),
  } as unknown as VertexAI
  return provider
}

function render(answer: string, segments: GroundingSupport["segment"][]) {
  const supports = segments.map((segment) => ({
    segment,
    groundingChunkIndices: [0],
  }))
  return processWebSearchCitations(answer, [source], supports, [], {}, 1)!
}

describe("Gemini web search citations", () => {
  test("places the citation after the Korean sentence using the UTF-8 offsets", () => {
    const answer = "지출 📊 예산 7억 원 확정.\n다음 항목."
    const result = render(answer, [
      { startIndex: 19, endIndex: 27, text: "7억 원" },
    ])
    expect(result.newCitations.map((c) => c.url)).toEqual([source.uri])
    expect(result.updatedAnswer).toBe(
      "지출 📊 예산 7억 원 확정. [1]\n다음 항목.",
    )
  })

  test("keeps ASCII citations at the end of their sentence", () => {
    expect(
      render("Budget is final.", [
        { startIndex: 0, endIndex: 6, text: "Budget" },
      ]).updatedAnswer,
    ).toBe("Budget is final. [1]")
  })

  test("inserting one marker does not shift later offsets", () => {
    const result = render("A.\nB.\nC.", [
      { startIndex: 0, endIndex: 1, text: "A" },
      { startIndex: 3, endIndex: 4, text: "B" },
    ])
    expect(result.updatedAnswer).toBe("A. [1]\nB. [1]\nC.")
    expect(result.newCitations).toHaveLength(1)
  })

  test("keeps the source when an excerpt disagrees with the answer", () => {
    const result = render("Budget.", [
      { startIndex: 0, endIndex: 6, text: "Income" },
    ])
    expect(result.updatedAnswer).toBe("Budget.")
    expect(result.newCitations.map((c) => c.url)).toEqual([source.uri])
  })

  test("a Gemini response retains valid sources when one referenced chunk is missing", async () => {
    const audit = { title: "Audit", uri: "https://example.org/audit" }
    const text = "예산.\n결산."
    const groundingMetadata = {
      groundingChunks: [{ web: source }, { web: source }, { web: audit }],
      groundingSupports: [
        {
          segment: { endIndex: 6, text: "예산" },
          groundingChunkIndices: [0, 1],
        },
        {
          segment: { startIndex: 8, endIndex: 14, text: "결산" },
          groundingChunkIndices: [2, 99],
        },
      ],
    }
    const chat = {
      sendMessage: async () => ({ text, candidates: [{ groundingMetadata }] }),
    }
    const sdk = { chats: { create: () => chat } } as unknown as GoogleGenAI
    const response = await new GeminiAIProvider(sdk).converse([], {
      modelId: "gemini",
      stream: false,
      webSearch: true,
    })
    const result = processWebSearchCitations(
      text,
      response.sources!,
      response.groundingSupports!,
      [],
      {},
      0,
    )!
    expect(result.updatedAnswer).toBe("예산. [0]\n결산.")
    expect(result.newCitations.map(({ url }) => url)).toEqual([
      source.uri,
      audit.uri,
    ])
  })

  test("forwards metadata after text, with part-relative segments intact", async () => {
    const supports = [
      {
        segment: { startIndex: 19, endIndex: 27, text: "7억 원" },
        groundingChunkIndices: [0],
      },
      {
        segment: { partIndex: 1, startIndex: 0, endIndex: 6, text: "지출" },
        groundingChunkIndices: [0],
      },
    ]
    async function* sendMessageStream() {
      yield { text: "지출 📊 " }
      yield { text: "예산 7억 원 확정." }
      yield {
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [{ web: source }],
              groundingSupports: supports,
            },
          },
        ],
      }
    }
    const provider = geminiProvider(sendMessageStream)
    const received = []
    for await (const chunk of provider.converseStream([], {
      modelId: "gemini",
      stream: true,
      webSearch: true,
    })) {
      received.push(chunk)
    }
    const final = received.at(-1)!
    expect(final.groundingSupports).toEqual(supports)
    const answer = received.map((chunk) => chunk.text ?? "").join("")
    const result = processWebSearchCitations(
      answer,
      final.sources!,
      final.groundingSupports!,
      [],
      {},
      0,
    )!
    expect(result.updatedAnswer).toBe("지출 📊 예산 7억 원 확정. [0]")
    expect(result.newCitations).toHaveLength(1)
  })

  test("handles a Vertex grounding-only chunk with an omitted quote", async () => {
    async function* chunks() {
      yield { candidates: [{ content: { parts: [{ text: "예산." }] } }] }
      yield {
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [{ web: source }],
              groundingSupports: [
                { segment: { endIndex: 6 }, groundingChunkIndices: [0] },
              ],
            },
          },
        ],
      }
    }
    const provider = vertexProvider(chunks)
    const received = []
    for await (const chunk of provider.converseStream([], {
      modelId: "gemini",
      stream: true,
      webSearch: true,
    })) {
      received.push(chunk)
    }
    expect(received).toHaveLength(2)
    const [text, final] = received
    const result = processWebSearchCitations(
      text.text!,
      final.sources!,
      final.groundingSupports!,
      [],
      {},
      0,
    )!
    expect(result.updatedAnswer).toBe("예산. [0]")
  })

  for (const [name, createProvider] of Object.entries({
    Gemini: geminiProvider,
    Vertex: vertexProvider,
  })) {
    test(`${name} keeps one inline marker for duplicate URLs across chunks`, async () => {
      const answer = "예산.\n결산."
      const audit = { title: "Audit", uri: "https://example.org/audit" }
      async function* chunks() {
        const content = { parts: [{ text: answer }] }
        const firstChunks = [
          { web: source },
          { retrievedContext: { title: "Internal" } },
        ]
        const laterChunks = [
          { web: { ...source, title: "Same URL" } },
          { web: audit },
        ]
        const groundingSupports = [
          {
            segment: { endIndex: 6, text: "예산" },
            groundingChunkIndices: [0, 2],
          },
          {
            segment: { startIndex: 8, endIndex: 14, text: "결산" },
            groundingChunkIndices: [1, 3],
          },
        ]
        yield {
          text: answer,
          candidates: [
            { content, groundingMetadata: { groundingChunks: firstChunks } },
          ],
        }
        yield { candidates: [{ groundingMetadata: { groundingSupports } }] }
        yield {
          candidates: [{ groundingMetadata: { groundingChunks: laterChunks } }],
        }
      }
      const provider = createProvider(chunks)
      const received = []
      for await (const chunk of provider.converseStream([], {
        modelId: "gemini",
        stream: true,
        webSearch: true,
      })) {
        received.push(chunk)
      }
      const final = received.at(-1)!
      expect(final.sources?.map(({ uri }) => uri)).toEqual([
        source.uri,
        audit.uri,
      ])
      const result = processWebSearchCitations(
        received.map((chunk) => chunk.text ?? "").join(""),
        final.sources!,
        final.groundingSupports!,
        [],
        {},
        0,
      )!
      expect(result.updatedAnswer).toBe("예산. [0]\n결산. [1]")
      expect(result.newCitations.map(({ url }) => url)).toEqual([
        source.uri,
        audit.uri,
      ])
    })
  }
})
