/**
 * Asks the real OpenAI and Gemini models through the code of the app: text, image, JSON, tools, failover.
 * Synthetic questions only. About 0.01 USD.
 *
 *   OPENAI_API_KEY=… GEMINI_API_KEY=… npx tsx scripts/verify-fallback-models.ts [openai|gemini]
 *
 * OPENAI_MODEL_UNDER_TEST tries another model with the same checks.
 */
import { GEMINI_MODEL, OPENAI_MODEL, geminiConfig, openaiParams } from '../lib/ai/models'
import { analyzeImageMultiProvider, chat } from '../lib/ai/providers'

const models = { openai: process.env.OPENAI_MODEL_UNDER_TEST || OPENAI_MODEL, gemini: GEMINI_MODEL }
type Name = keyof typeof models
const names = (process.argv[2] ? [process.argv[2]] : ['openai', 'gemini']) as Name[]
const system = 'Si pomočnik LiftGO, slovenskega portala za iskanje obrtnikov. Odgovarjaj v knjižni slovenščini, kratko in jasno. Ne obljubljaj cen in ne izmišljuj podatkov.'
const questions = [
  'V kopalnici mi pušča cev pod umivalnikom. Kaj naj naredim takoj in koga naj pokličem?',
  'Koliko bo stala menjava kotla v hiši v Kopru?',
  'Primerjaj ponudbi: A je 1.200 € v 5 dneh z 2 letoma garancije, B je 950 € v 14 dneh brez garancije.',
  'Napiši kratek opis povpraševanja: dve sobi, 40 m2, beljenje, stene so razpokane, Maribor, do konca januarja.',
]
/** A red square, 64 × 64 */
const RED = 'https://dummyimage.com/64x64/ff0000/ff0000.png'
const weather = { name: 'najdi_mojstra', description: 'Poišče mojstra po stroki in kraju', parameters: { type: 'object', properties: { stroka: { type: 'string' }, kraj: { type: 'string' } }, required: ['stroka', 'kraj'] } }
const toolQuestion = 'Poišči vodovodarja v Kopru.'

async function tools(name: Name): Promise<string> {
  const messages = [{ role: 'user', content: toolQuestion }]
  const [url, headers, body] = name === 'openai'
    ? ['https://api.openai.com/v1/chat/completions', { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      { ...openaiParams(models.openai, 300), messages, tools: [{ type: 'function', function: weather }] }]
    : [`https://generativelanguage.googleapis.com/v1beta/models/${models.gemini}:generateContent`, { 'x-goog-api-key': process.env.GEMINI_API_KEY! },
      { contents: [{ parts: [{ text: toolQuestion }] }], tools: [{ functionDeclarations: [weather] }], generationConfig: geminiConfig(models.gemini, 300) }]
  const response = await fetch(url as string, { method: 'POST', headers: { 'content-type': 'application/json', ...(headers as Record<string, string>) }, body: JSON.stringify(body) })
  const text = await response.text()
  if (!response.ok) throw new Error(`${response.status} ${JSON.parse(text).error?.message}`)
  if (!/najdi_mojstra/.test(text) || !/Kop/.test(text)) throw new Error('no tool call')
  return 'najdi_mojstra(…Koper)'
}

async function main() {
  let failed = 0
  const check = async (label: string, run: () => Promise<string>) => {
    const start = Date.now()
    try {
      const note = await run()
      console.log(`PASS ${label} (${Date.now() - start} ms)\n     ${note.replace(/\n/g, '\n     ')}`)
    } catch (error) {
      failed++
      console.log(`FAIL ${label}: ${error instanceof Error ? error.message : error}`)
    }
  }
  for (const name of names) {
    const options = { provider: name, model: models[name], maxTokens: 700, systemPrompt: system }
    await Promise.all([
      ...questions.map((question, i) => check(`${models[name]} besedilo ${i + 1}`, async () => {
        const answer = await chat([{ role: 'user', content: question }], options)
        if (!answer.content || answer.usage.outputTokens === 0) throw new Error('empty')
        return `${answer.usage.inputTokens}+${answer.usage.outputTokens} žetonov, ${answer.costUsd.toFixed(6)} USD\n${answer.content}`
      })),
      check(`${models[name]} JSON`, async () => {
        const answer = await chat([{ role: 'user', content: 'Pušča cev, Koper, nujno. Vrni samo JSON brez oznak: {"kategorija": string, "kraj": string, "nujno": boolean}' }], options)
        const data = JSON.parse(answer.content.replace(/^```(json)?|```$/g, ''))
        if (data.kraj !== 'Koper' || data.nujno !== true) throw new Error(answer.content)
        return JSON.stringify(data)
      }),
      check(`${models[name]} slika`, async () => {
        const { analysis } = await analyzeImageMultiProvider(RED, 'Katere barve je slika? Odgovori z eno besedo v slovenščini.', { provider: name, model: models[name], maxTokens: 200 })
        if (!/rde/i.test(analysis)) throw new Error(analysis)
        return analysis
      }),
      check(`${models[name]} orodje`, () => tools(name)),
    ])
  }
  process.exit(failed ? 1 : 0)
}
void main()
