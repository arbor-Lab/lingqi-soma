// Tier-selection test for dsh-pet's LocalPlanner.
// No GPU probing and no model loading: free VRAM / resident models are stubbed,
// so this runs in a second and is safe to run while the companion is live.
//
//   node --test tests/local_tier_test.mjs

import test from 'node:test'
import assert from 'node:assert/strict'
import { LocalPlanner } from '../dsh-plugins/dsh-pet/lib/local.js'

function makePlanner({ free, resident = [], play = false, playing = false, lowInstalled = true }) {
  const logs = []
  const planner = new LocalPlanner({
    cfg: {
      localModel: {
        model: 'qwen3:8b',
        lowVramModel: 'qwen3:4b',
        playModePath: 'Z:/does-not-exist/play-mode.json',
        needHighMiB: 6000,
        needLowMiB: 3400,
        reserveIdleMiB: 900,
        reservePlayMiB: 2600,
        floorPlayMiB: 1200,
        upgradeMarginMiB: 400,
      },
    },
    log: (...parts) => logs.push(parts.join(' ')),
    writeAction: async () => {},
    isPlaying: () => playing,
  })
  planner.playFlag = () => play
  planner.freeMiB = async () => ({ free, total: 16303 })
  planner.loaded = async () => resident.map((name) => ({ name, size_vram: 0 }))
  planner.lowReady = async () => lowInstalled
  planner.evict = (model) => logs.push(`EVICT ${model}`)
  planner.logs = logs
  return planner
}

test('idle, plenty of room -> keeps the 8B', async () => {
  const p = makePlanner({ free: 8500 })
  assert.equal(await p.resolveModel(), 'qwen3:8b')
  assert.equal(p.stats.tier, 'high')
})

test('play mode with a full card -> demotes to the 4B', async () => {
  const p = makePlanner({ free: 3000, play: true })
  assert.equal(await p.resolveModel(), 'qwen3:4b')
  assert.equal(p.stats.tier, 'low')
  assert.equal(p.stats.playMode, true)
})

test('detected game also counts as play mode', async () => {
  const p = makePlanner({ free: 3000, playing: true })
  assert.equal(await p.resolveModel(), 'qwen3:4b')
})

test('8B already resident and still roomy -> stays put', async () => {
  const p = makePlanner({ free: 2000, resident: ['qwen3:8b'], play: true })
  assert.equal(await p.resolveModel(), 'qwen3:8b')
})

test('8B resident but headroom gone -> unloads it for the 4B', async () => {
  const p = makePlanner({ free: 900, resident: ['qwen3:8b'], play: true })
  assert.equal(await p.resolveModel(), 'qwen3:4b')
  assert.ok(p.logs.includes('EVICT qwen3:8b'))
})

test('4B resident, card now free -> upgrades back to the 8B', async () => {
  const p = makePlanner({ free: 4200, resident: ['qwen3:4b'] })
  assert.equal(await p.resolveModel(), 'qwen3:8b')
  assert.ok(p.logs.includes('EVICT qwen3:4b'))
})

test('4B resident, borderline room -> no reload churn', async () => {
  const p = makePlanner({ free: 3200, resident: ['qwen3:4b'] })
  assert.equal(await p.resolveModel(), 'qwen3:4b')
})

test('4B not installed -> never demotes', async () => {
  const p = makePlanner({ free: 500, play: true, lowInstalled: false })
  assert.equal(await p.resolveModel(), 'qwen3:8b')
})
