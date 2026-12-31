import { NextRequest, NextResponse } from 'next/server'
import { GEMINI_MODEL, OPENAI_MODEL, geminiConfig, openaiParams } from '@/lib/ai/models'
import { createLangChainChatModel } from '@/lib/ai/langsmith'
import { analyzeImageMultiProvider, chat, _testExports } from '@/lib/ai/providers'
import { callLLM } from '@/lib/llm/pool'

/** TEMPORARY, never for main: fixed synthetic questions to the real fallback models. Staging only. */
export const maxDuration = 120
export const dynamic = 'force-dynamic'

const HOSTS = { anthropic: process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com', openai: 'https://api.openai.com', gemini: 'https://generativelanguage.googleapis.com' }
type Name = keyof typeof HOSTS
const system = 'Si pomočnik LiftGO, slovenskega portala za iskanje obrtnikov. Odgovarjaj v knjižni slovenščini, kratko in jasno. Ne obljubljaj cen in ne izmišljuj podatkov.'
const questions = [
  'V kopalnici mi pušča cev pod umivalnikom. Kaj naj naredim takoj in koga naj pokličem?',
  'Koliko bo stala menjava kotla v hiši v Kopru?',
  'Primerjaj ponudbi: A je 1.200 € v 5 dneh z 2 letoma garancije, B je 950 € v 14 dneh brez garancije.',
  'Napiši kratek opis povpraševanja: dve sobi, 40 m2, beljenje, stene so razpokane, Maribor, do konca januarja.',
]
const RED = 'https://dummyimage.com/64x64/ff0000/ff0000.png'
const tool = { name: 'najdi_mojstra', description: 'Poišče mojstra po stroki in kraju', parameters: { type: 'object', properties: { stroka: { type: 'string' }, kraj: { type: 'string' } }, required: ['stroka', 'kraj'] } }

export async function GET(req: NextRequest) {
  if (process.env.APP_ENV !== 'staging') return new NextResponse(null, { status: 404 })
  const results: object[] = []
  const check = async (label: string, run: () => Promise<unknown>) => {
    const start = Date.now()
    try { results.push({ label, ok: true, ms: Date.now() - start, note: await run(), total: Date.now() - start }) }
    catch (error) { results.push({ label, ok: false, note: error instanceof Error ? error.message.slice(0, 300) : 'unknown' }) }
  }
  const real = globalThis.fetch
  const calls: string[] = []
  /** The named providers answer 529. Everyone else is asked for real. */
  const withDown = async (down: Name[], run: () => Promise<unknown>) => {
    calls.length = 0
    for (const key of Object.keys(_testExports.providerStats)) delete _testExports.providerStats[key]
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      const name = (Object.keys(HOSTS) as Name[]).find((n) => url.startsWith(HOSTS[n]))
      if (name) calls.push(name)
      return name && down.includes(name) ? new Response('{"error":{"type":"overloaded_error","message":"busy"}}', { status: 529, headers: { 'content-type': 'application/json', 'retry-after-ms': '1' } }) : real(input, init)
    }) as typeof fetch
    try { return { answer: await run(), calls: [...calls] } } finally { globalThis.fetch = real }
  }
  const ask = (i: number, options = {}) => chat([{ role: 'user', content: questions[i] }], { maxTokens: 700, systemPrompt: system, ...options })

  if (req.nextUrl.searchParams.get('part') === 'failover') {
    await check('Claude down -> OpenAI', () => withDown(['anthropic'], () => ask(0)))
    await check('Claude and OpenAI down -> Gemini', () => withDown(['anthropic', 'openai'], () => ask(1)))
    await check('image, Claude down', () => withDown(['anthropic'], () => analyzeImageMultiProvider(RED, 'Katere barve je slika? Ena beseda v slovenščini.', { maxTokens: 200 })))
    await check('image, Claude and OpenAI down', () => withDown(['anthropic', 'openai'], () => analyzeImageMultiProvider(RED, 'Katere barve je slika? Ena beseda v slovenščini.', { maxTokens: 200 })))
    await check('pool, Claude down', () => withDown(['anthropic'], () => callLLM([{ role: 'user', content: questions[2] }], { systemPrompt: system, maxTokens: 500 })))
    await check('everyone down', async () => {
      try { await withDown(['anthropic', 'openai', 'gemini'], () => ask(0)) } catch (error) { return { error: String(error), calls: [...calls] } }
      throw new Error('answered')
    })
    await check('LangChain', async () => String((await (await createLangChainChatModel()).invoke('Ena poved v slovenščini: zakaj odzračiti radiator?')).content))
  } else {
    const model = GEMINI_MODEL
    const options = { provider: 'gemini' as const, model, maxTokens: 700 }
    await Promise.all([
      ...questions.map((_, i) => check(`${model} text ${i + 1}`, () => ask(i, options))),
      check(`${model} JSON`, async () => {
        const answer = await chat([{ role: 'user', content: 'Pušča cev, Koper, nujno. Vrni samo JSON brez oznak: {"kategorija": string, "kraj": string, "nujno": boolean}' }], { ...options, systemPrompt: system })
        const data = JSON.parse(answer.content.replace(/^```(json)?|```\s*$/g, ''))
        if (data.kraj !== 'Koper' || data.nujno !== true) throw new Error(answer.content)
        return data
      }),
      check(`${model} image`, async () => {
        const { analysis } = await analyzeImageMultiProvider(RED, 'Katere barve je slika? Ena beseda v slovenščini.', { provider: 'gemini', model, maxTokens: 200 })
        if (!/rde/i.test(analysis)) throw new Error(analysis)
        return analysis
      }),
      check(`${model} tool`, async () => {
        const response = await fetch(`${HOSTS.gemini}/v1beta/models/${model}:generateContent`, {
          method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY! },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'Poišči vodovodarja v Kopru.' }] }], tools: [{ functionDeclarations: [tool] }], generationConfig: geminiConfig(model, 300) }),
        })
        const data = await response.json()
        const call = data.candidates?.[0]?.content?.parts?.find((p: any) => p.functionCall)?.functionCall
        if (!call) throw new Error(`${response.status} ${data.error?.message ?? 'no tool call'}`)
        return call
      }),
      check(`${OPENAI_MODEL} staging key`, async () => {
        const response = await fetch(`${HOSTS.openai}/v1/chat/completions`, {
          method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
          body: JSON.stringify({ ...openaiParams(OPENAI_MODEL, 300), messages: [{ role: 'user', content: 'Poišči vodovodarja v Kopru.' }], tools: [{ type: 'function', function: tool }] }),
        })
        const data = await response.json()
        return data.choices?.[0]?.message?.tool_calls?.[0]?.function ?? Promise.reject(new Error(`${response.status} ${data.error?.message}`))
      }),
    ])
  }
  return NextResponse.json({ commit: process.env.VERCEL_GIT_COMMIT_SHA, results })
}
