import { generateText, type ModelMessage } from 'ai'

export const AI_MODEL = 'google/gemini-2.5-flash-lite'

interface GenerateRequest {
  contents: Array<{
    role: string
    parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>
  }>
  generationConfig?: { temperature?: number; maxOutputTokens?: number }
}

function toMessage({ role, parts }: GenerateRequest['contents'][number]): ModelMessage {
  if (role === 'model') {
    return { role: 'assistant', content: parts.map((part) => part.text ?? '').join('') }
  }
  return {
    role: 'user',
    content: parts.map((part) =>
      part.inlineData
        ? { type: 'file' as const, data: part.inlineData.data, mediaType: part.inlineData.mimeType }
        : { type: 'text' as const, text: part.text ?? '' }
    ),
  }
}

/** Vercel AI Gateway behind the request shape the callers already use. Auth is Vercel OIDC or AI_GATEWAY_API_KEY. */
export function createGatewayModel(model: string) {
  return {
    async generateContent({ contents, generationConfig }: GenerateRequest) {
      const result = await generateText({
        model,
        messages: contents.map(toMessage),
        temperature: generationConfig?.temperature,
        maxOutputTokens: generationConfig?.maxOutputTokens,
      })
      return { response: { text: () => result.text } }
    },
  }
}

export const geminiModel = createGatewayModel(AI_MODEL)
