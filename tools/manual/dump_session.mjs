// Read a DSH session log (zstd, possibly multi-frame) and print model-visible parts.
// usage: node dump_session.mjs <session-file> [systemChars]
import { createReadStream, readFileSync } from 'node:fs'
import { createZstdDecompress } from 'node:zlib'

const [, , file, systemChars = '1200'] = process.argv

function decompressAll(buf) {
  return new Promise((resolve, reject) => {
    const chunks = []
    const stream = createZstdDecompress()
    stream.on('data', (c) => chunks.push(c))
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    stream.on('error', reject)
    const src = createReadStream(file)
    src.on('error', reject)
    src.pipe(stream)
  })
}

const text = await decompressAll(readFileSync(file))
const lines = text.split('\n').filter((l) => l.trim().startsWith('{'))
const events = lines.map((l) => {
  try {
    return JSON.parse(l)
  } catch {
    return null
  }
}).filter(Boolean)
console.log(`bytes: ${text.length}, events: ${events.length}`)

const counts = {}
for (const e of events) counts[e.type] = (counts[e.type] || 0) + 1
console.log('types:', JSON.stringify(counts))

function blocksText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('')
}

const systems = events.filter((e) => e.type === 'system/message')
if (systems.length) {
  const last = systems[systems.length - 1]
  const t = blocksText(last.data?.message?.content ?? last.data?.content)
  console.log(`\n=== last system message (${t.length} chars) ===`)
  console.log(t.slice(0, Number(systemChars)))
  console.log('...')
}

const users = events.filter((e) => e.type === 'user/message')
console.log(`\n=== last user messages (${users.length}) ===`)
for (const u of users.slice(-5)) {
  console.log('-', JSON.stringify(blocksText(u.data?.message?.content ?? u.data?.content).slice(0, 160)))
}

const assistants = events.filter((e) => e.type === 'assistant/message' || e.type === 'assistant/attempt')
console.log(`\n=== last assistant messages (${assistants.length}) ===`)
for (const a of assistants.slice(-3)) {
  console.log('-', JSON.stringify(blocksText(a.data?.message?.content ?? a.data?.content).slice(0, 200)))
}
