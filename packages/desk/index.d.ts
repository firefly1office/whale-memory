export interface DeskWindow {
  from: number
  until: number
}

export interface DeskScriptAction {
  id: string
  action: string
  args?: Record<string, unknown>
}

export interface DeskEnvironment {
  base: string
  now(): number
  advance(ms: number): number
  advanceTo(ms: number): number
  issueGrant(overrides?: Record<string, unknown>): string
  close(): void
  [key: string]: unknown
}

export interface VerificationResult {
  verdict: 'match' | 'mismatch' | 'indeterminate' | string
  reasons?: string[]
  counts?: Record<string, number>
  [key: string]: unknown
}

export declare function createEnvironment(options?: { t0?: number; scope?: string }): DeskEnvironment
export declare function runOpportunity(env: DeskEnvironment, options: {
  grantRef: string
  window: DeskWindow
  script: DeskScriptAction[]
  requestKey?: string
  timeoutMs?: number
  [key: string]: unknown
}): Promise<Record<string, any>>
export declare function buildOperations(env: DeskEnvironment, script: DeskScriptAction[], effects: unknown, options?: { includeUnconfirmed?: boolean }): unknown[]
export declare function verify(env: DeskEnvironment, options: { before: unknown; operations: unknown[]; timeoutMs?: number }): Promise<VerificationResult>
export declare function createHostEnvironment(options: { base: string }): DeskEnvironment
export declare function createInteractiveFixture(options: { env: DeskEnvironment; options?: Record<string, unknown> }): Record<string, any>
export declare function openFrontFixture(options: { context: unknown; restoreBase?: string; options?: Record<string, unknown> }): Record<string, any>
export declare function readClosedVault(options: Record<string, unknown>): unknown
export declare function verifySealed(options: Record<string, unknown>): VerificationResult
export declare const workspace: Record<string, (...args: any[]) => any>
export declare const Scheduler: new (...args: any[]) => any
export declare const privateDesk: (...args: any[]) => any
export declare const vault: (...args: any[]) => any
export declare const seal: (...args: any[]) => any
export declare const unseal: (...args: any[]) => any

type DeskRecord = Record<string, any>
type DeskBuffer = typeof globalThis extends { Buffer: { prototype: infer B } } ? B : Uint8Array
type VaultPaths = { root: string; control: string; replica: string }
type FileSnapshot = { size: number; sha: string; mtimeMs: number }

export declare function createGrantRegistry(): {
  issue(record: DeskRecord): string
  get(ref: string): Readonly<DeskRecord> | null
  revoke(ref: string): boolean
  size(): number
  quiesce<T>(fn: () => T): T
}
export declare function createEntryAuthority(secret?: DeskBuffer): {
  readonly kind: 'fixture_enter'
  issue(fields: {
    scope: string; environment: string; slotId: string; generation: string
    subject: string; turnId: string; notBefore: number; notAfter: number; nonce?: string
  }): Readonly<DeskRecord>
  verify(proof: unknown): { ok: true; fields: DeskRecord } | { ok: false; reason: 'proof' }
  hasNonce(nonce: string): boolean
  consumeNonce(nonce: string): void
}
export declare function environmentDigest(grant: DeskRecord): string
export declare function grantDigest(grant: DeskRecord): string
export declare function createPersistentTrust(dir: string): {
  registry: ReturnType<typeof createGrantRegistry>
  authority: ReturnType<typeof createEntryAuthority>
  activate(): void
  close(): void
}
export declare function createGrantExecutionGuard(dir: string, grantRef: string, schedulerFile: string): {
  check(expected?: DeskRecord): boolean
  run<T>(expected: DeskRecord, fn: () => T | Promise<T>): Promise<T | { ok: false; code: 'forbidden' }>
  close(): void
}
export declare function createExecutionGuard(config: DeskRecord & (
  { trustDir?: null } | { trustDir: string; seed: DeskRecord & { grantRef: string }; schedulerFile: string }
)): Promise<ReturnType<typeof createGrantExecutionGuard>>
export declare function createGateway(options: {
  desk: { prepare(name: string, args: DeskRecord): { operationId?: string; run(): Promise<DeskRecord> } }
  evidence: Pick<ReturnType<typeof createEvidence>, 'record'>
  batchKey: DeskBuffer
  pageSize?: number
  maxResultBytes?: number
  onEffect?: (effect: DeskRecord) => void
  blocked?: boolean
}): {
  act(decisionId: string, action: string, args: DeskRecord): Promise<DeskRecord>
  deliver(): void
  clearCreds(): void
  readonly snapshotId: number
  state(): DeskRecord
  knownItems(): DeskRecord[]
  listAllForSnapshot(): Promise<DeskRecord[]>
  setBlocked(value: boolean): void
}
export declare function createEvidence(file: string): {
  file: string
  record(entry: DeskRecord, options?: { sync?: boolean }): void
  sync(): void
  close(): void
}
export declare function createScheduler(options: DeskRecord): InstanceType<typeof Scheduler>
export declare function createOrdinaryEntry(scheduler: InstanceType<typeof Scheduler>): {
  requestSchedule(grantRef: string, window: DeskWindow, requestKey: string): { accepted: boolean }
  requestRevise(slotRef: string, expectedSeq: number, window: DeskWindow, requestKey: string): { accepted: boolean }
  requestStop(target: unknown, reason: string, requestKey: string): { accepted: boolean }
  requestEnter(slotRef: string, proof: unknown): { accepted: boolean }
}
export declare function provisionLease(control: string): void
export declare function acquire(control: string): { active(): boolean; release(): void }
export declare function vaultFiles(paths: VaultPaths): { main: string; control: string; rescue: string }
export declare function snapshotRelevantFiles(paths: Record<string, string>): Record<string,
  ({ ok: true } & FileSnapshot) | { ok: false; code?: string }>
export declare function snapshotTree(base: string, options?: { exclude?: string[] }): Record<string, FileSnapshot>

export declare function scheduleSlot(env: DeskEnvironment, grantRef: string, window: DeskWindow, requestKey?: string): string
export declare function offerSlot(env: DeskEnvironment, slotRef: string): DeskRecord
export declare function issueProof(env: DeskEnvironment, slotRef: string, overrides?: DeskRecord): Readonly<DeskRecord>
export declare function enterSlot(env: DeskEnvironment, slotRef: string, proof?: DeskRecord | null, overrides?: DeskRecord): { res: DeskRecord; proof: DeskRecord }
export declare function reopenScheduler(env: DeskEnvironment): InstanceType<typeof Scheduler>
export declare function startPrivateChild(env: DeskEnvironment, options: {
  slotRef: string
  runId: string
  script: DeskScriptAction[]
  fault?: unknown
  onWaiting?: (api: DeskRecord, message: DeskRecord) => void
  timeoutMs?: number
  evidenceFile?: string
}): DeskRecord & { done: Promise<DeskRecord> }
export declare function seedItems(env: DeskEnvironment, items: { title: string; text: string }[]): Promise<string[]>
export declare function stageOnlyWrite(env: DeskEnvironment, options: {
  action?: string; args: DeskRecord; readItemId?: string | null
}): Promise<{ operationId?: string; res: DeskRecord }>
export declare function classify(script: DeskScriptAction[], effects: DeskRecord[], before: unknown, end: unknown): { labels: string[]; perEffect: DeskRecord[] }
export declare function snapshotState(env: DeskEnvironment): DeskRecord
export declare function snapshotValue(env: DeskEnvironment): { format: string; state: DeskRecord; pending: DeskRecord }
export declare function grantOf(env: DeskEnvironment, grantRef: string): Readonly<DeskRecord> | null
export declare function schedulerLabels(slot: DeskRecord | null, enterResult?: DeskRecord | null): string[]
export declare function invokeVerifier(handle: unknown, options?: { timeoutMs?: number; verifierScript?: string }): Promise<VerificationResult>
