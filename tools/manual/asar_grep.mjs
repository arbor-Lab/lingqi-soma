// Tiny grep for files inside app.asar (native rg cannot read the archive).
// usage: node asar_grep.mjs <file> <regex> [maxHits]
import { readFileSync } from 'node:fs'

const [, , file, pattern, max = '80'] = process.argv
const re = new RegExp(pattern)
const lines = readFileSync(file, 'utf8').split(/\r?\n/)
let hits = 0
for (let i = 0; i < lines.length; i += 1) {
  if (re.test(lines[i])) {
    console.log(`${i + 1}: ${lines[i].trim().slice(0, 240)}`)
    hits += 1
    if (hits >= Number(max)) break
  }
}
if (!hits) console.log('(no match)')
