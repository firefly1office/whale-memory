// 旧包 whale-memory-core 的类型：每个入口都只转给 then-later，写着旧包名的 TypeScript 程序照样过，而且拿到的是真类型，不是 any。
// then-later 在这里没有装，由 tsconfig.json 的 paths 指到 packages/core。
import { selfExperience, searchMemory, waking } from '../packages/whale-memory-core/index.js'
import { addExperience, type Experience, type Weight } from '../packages/whale-memory-core/lib/self-experience.js'
import { exportMemory } from '../packages/whale-memory-core/lib/export-memory.js'
import { runDoctor } from '../packages/whale-memory-core/lib/ops/doctor.js'
import * as now from '../packages/core/index.js'

const made: Experience = addExperience('/tmp/then-later', { text: '灯塔', weight: 'important' })
const weight: Weight = made.weight
console.log(weight, waking, exportMemory, runDoctor)

// 旧包里的就是新包里的：两个方向都赋得过去
const same: typeof now.selfExperience = selfExperience
const back: typeof selfExperience = now.selfExperience
const search: typeof now.searchMemory = searchMemory
console.log(same, back, search)

// @ts-expect-error 参数写错了要报：要是拿到的是 any，这一行就不会报，这里反而红
addExperience('/tmp/then-later', { text: 1 })
// @ts-expect-error 从包入口拿的也一样
selfExperience.addExperience('/tmp/then-later', { text: 1 })
