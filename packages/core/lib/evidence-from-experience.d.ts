import type { Fact, Verdict } from './evidence-policy.js'
import type { Experience } from './self-experience.js'

/** 封存的经历默认不抽；includeSealed: true 才收（下面几个函数都一样） */
export interface BridgeOptions { subject?: string; includeSealed?: boolean }

export function moodFacts(experiences: Experience[], opts?: BridgeOptions): Fact[]
export function quoteFacts(experiences: Experience[], opts?: BridgeOptions): Fact[]
/** 她对每件事的感觉：slot 为 feeling:<经历 id>；后来写了感觉的后记会取代前一条 */
export function feelingFacts(experiences: Experience[], opts?: BridgeOptions): Fact[]
export function factsFromExperiences(experiences: Experience[], opts?: BridgeOptions): Fact[]
export function ask(experiences: Experience[], opts: BridgeOptions & { slot: string; at?: string }): Verdict
