import { LocalPlanner } from 'file:///D:/AI_Assistant/dsh-plugins/dsh-pet/lib/local.js'

const log = (m) => console.log(m)
const planner = new LocalPlanner({ cfg: { localModel: { enabled: true, model: 'qwen3:8b' } }, log, writeAction: async (a) => console.log('  action ->', JSON.stringify(a)) })

const cases = [
  { name: '晴早，有作物，没熟', kind: 'new_day', state: { day: 15, season: 'summer', weather: 'sunny', time: 600, location: 'Farm', player: { money: 365 }, companions: { health: 100, stamina: 270, inventory: [], surroundings: { tiles: [] } } }, seeds: 0, crops: 0 },
  { name: '雨早', kind: 'new_day', state: { day: 16, season: 'summer', weather: 'rain', time: 620, location: 'Farm', player: { money: 400 }, companions: { health: 100, stamina: 268, inventory: [], surroundings: { tiles: [] } } }, seeds: 0, crops: 0 },
  { name: '深夜 23:50', kind: 'late_night', state: { day: 16, season: 'summer', weather: 'sunny', time: 2350, location: 'Farm', player: { money: 400 }, companions: { health: 90, stamina: 40, inventory: [], surroundings: { tiles: [] } } }, seeds: 2, crops: 1 },
]

if (!(await planner.available())) {
  console.error('Ollama not reachable at http://127.0.0.1:11434')
  process.exit(1)
}

for (const c of cases) {
  const t0 = Date.now()
  const plan = await planner.plan(c.kind, c.state, { seeds: c.seeds, crops: c.crops })
  console.log(`[${c.name}] ${Date.now() - t0}ms -> ${JSON.stringify(plan)}`)
}
console.log('stats:', JSON.stringify(planner.stats))
