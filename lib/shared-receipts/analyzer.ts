import { buildReceiptInlineData } from '@/lib/gemini/receipt-inline-data'
import { geminiModel } from '@/lib/gemini/client'
import { createExpenseCategoryGuidance } from '@/lib/gemini/category-guidance'
import { parseReceiptProposal, type ReceiptProposal } from './proposal'

interface GeminiGenerator {
  generateContent(request: {
    contents: Array<{
      role: string
      parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>
    }>
    generationConfig: { temperature: number; maxOutputTokens?: number }
  }): Promise<{ response: { text(): string } }>
}

export function createUniversalReceiptPrompt(): string {
  return `Analiza la imagen como evidencia financiera, sin asumir que es un gasto.
Clasifica transaction_type como exactamente uno de: purchase, income, own_transfer, third_party_transfer, card_payment, refund, yield, unknown.
Devuelve SOLO JSON con estas claves:
{"transaction_type":"unknown","amount":null,"currency":null,"occurred_at":null,"merchant_or_counterparty":null,"payment_rail":null,"account_hint":null,"card_last_four":null,"card_brand":null,"card_issuer":null,"installments":null,"reference":null,"category_suggestion":null,"operation_status":"unknown","confidence":0,"warnings":[],"evidence":[]}
Reglas:
- operation_status: completed solo cuando la imagen indica pago aprobado, realizado o completado; pending para pendiente/en proceso; rejected para rechazado/anulado; unknown si no hay evidencia explícita. Incluye el texto justificativo en evidence.
- amount es positivo y currency usa ISO 4217 (ARS/USD cuando corresponda).
- Respeta el formato monetario argentino: el punto separa miles y la coma separa decimales. Por ejemplo, $4.100 significa 4100 ARS y $30.240,78 significa 30240.78 ARS.
- occurred_at es ISO 8601 con offset; no inventes fecha, monto, moneda ni contraparte.
- En comprobantes MODO, "Para <nombre>" identifica al destinatario y "Transferencia de <nombre>" identifica al emisor. merchant_or_counterparty debe ser el destinatario de una transferencia saliente, no el emisor.
- En comprobantes MODO, "Pagaste a <nombre>" es una compra (purchase); ese nombre es merchant_or_counterparty. Determina el medio por la fuente visible: si muestra una cuenta bancaria y no muestra ninguna tarjeta, payment_rail debe ser bank_transfer; solo usa debit_card o credit_card cuando la tarjeta esté explícitamente visible.
- merchant_or_counterparty debe contener el nombre visible del comercio, local o destinatario que permita reconocer el movimiento. No uses "MODO", el banco, un CUIT/CBU ni un número de operación como contraparte.
- Nunca uses como merchant_or_counterparty el banco o la billetera de destino. En el "Detalle" de MODO, "A <banco o billetera> • Cuenta <n>" (por ejemplo "A Mercado Pago • Cuenta 8657") es la cuenta que recibe; la contraparte es el nombre de la persona o comercio que se ve en la pantalla.
- account_hint es SOLO la cuenta de origen (de donde sale la plata), con el nombre del banco o billetera tal como se ve. En MODO figura como "Desde la cuenta <banco> • Cuenta <n>" o "De <banco> • Cuenta <n>". Ejemplo: "Banco Nación • Cuenta 5964". Nunca uses la cuenta de destino ("A su cuenta" o "A <banco>"); si el origen no se ve, usa null.
- Un comprobante de MODO, o su pantalla "Detalle" con "Transferiste" o "Pagaste", corresponde a una operación ya realizada: operation_status completed, salvo que indique pendiente, en proceso, rechazado o anulado. "Transferiste" a otra persona es third_party_transfer.
- La frase "A su cuenta" debajo del destinatario se refiere a la cuenta de ese destinatario. Si emisor y destinatario son personas diferentes, clasifica third_party_transfer, no own_transfer.
- payment_rail: cash, card, debit_card, credit_card, bank_transfer, wallet, unknown o null.
- card_last_four contiene solo los ultimos 4 digitos. Nunca devuelvas tarjeta completa, CBU/CVU, CUIT/CUIL ni secretos.
- card_brand contiene la marca visible de la tarjeta, por ejemplo Visa, Mastercard o American Express; usa null si no aparece explícitamente.
- card_issuer contiene el banco o emisor visible de la tarjeta, por ejemplo Banco Nación, BBVA o Galicia; usa null si no aparece explícitamente.
${createExpenseCategoryGuidance({ allowNull: true })}
- Devuelve la eleccion en category_suggestion.
- evidence contiene fragmentos visuales breves que justifican campos, sin identificadores sensibles completos.
- Si la evidencia no alcanza, usa null, transaction_type unknown cuando corresponda, baja confidence y agrega insufficient_evidence a warnings.`
}

export async function generateUniversalReceiptProposal(
  input: { mimeType: string; bytes: Uint8Array },
  model: GeminiGenerator = geminiModel,
): Promise<ReceiptProposal> {
  const file = new File([Buffer.from(input.bytes)], 'shared-receipt', { type: input.mimeType })
  const inlineData = await buildReceiptInlineData(file)
  const result = await model.generateContent({
    contents: [
      {
        role: 'user',
        parts: [{ text: createUniversalReceiptPrompt() }, { inlineData }],
      },
    ],
    generationConfig: { temperature: 0.1, maxOutputTokens: 1000 },
  })
  const raw = result.response.text().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  return parseReceiptProposal(JSON.parse(raw))
}
