// Syntax/import smoke check for the dsh-pet bundle (no DSH runtime needed).
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..', 'dsh-plugins', 'dsh-pet')
const files = [
  'index.js',
  'lib/util.js',
  'lib/state.js',
  'lib/qq.js',
  'lib/voice.js',
  'lib/agent.js',
  'lib/pet.js',
]

let failed = 0
for (const file of files) {
  try {
    await import(pathToFileURL(resolve(root, file)).href)
    console.log(`ok   ${file}`)
  } catch (err) {
    failed += 1
    console.error(`FAIL ${file}: ${err && err.stack ? err.stack : err}`)
  }
}

// Pure functions worth exercising without a model.
const { splitLines } = await import(pathToFileURL(resolve(root, 'lib/util.js')).href)
const sample = [
  '嗯，今天图书馆又断网了。',
  '你别熬太晚，明天还要早起。',
].join('\n')
const lines = splitLines(sample, 42, 3)
console.log('splitLines ->', JSON.stringify(lines))
if (lines.length !== 2) {
  failed += 1
  console.error('FAIL splitLines kept the wrong number of lines')
}

const { parseOneBotEvent } = await import(pathToFileURL(resolve(root, 'lib/qq.js')).href)
const ev = parseOneBotEvent({
  post_type: 'message',
  message_type: 'private',
  self_id: 20000002,
  user_id: 10000001,
  message_id: 123,
  sender: { nickname: 'Tester' },
  message: [{ type: 'text', data: { text: '在吗' } }],
})
console.log('parseOneBotEvent ->', JSON.stringify(ev))
if (!ev || ev.text !== '在吗' || ev.kind !== 'private') {
  failed += 1
  console.error('FAIL parseOneBotEvent')
}

process.exit(failed ? 1 : 0)
