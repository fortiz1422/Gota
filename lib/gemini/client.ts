import { GoogleGenerativeAI } from '@google/generative-ai'

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY!)

export const geminiModel = genAI.getGenerativeModel(
  { model: 'gemini-3.5-flash-lite' },
  { apiVersion: 'v1' }
)
