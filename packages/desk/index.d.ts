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
  cfg: VaultConfig
  scheduler: InstanceType<typeof Scheduler>
  registry: ReturnType<typeof createGrantRegistry>
  authority: ReturnType<typeof createEntryAuthority>
  now(): number
  advance(ms: number): number
  advanceTo(ms: number): number
  issueGrant(overrides?: Record<string, unknown>): string
  close(): void
  [key: string]: unknown
}

export interface VerificationResult {
  verdict: 'match' | 'mismatch' | 'indeterminate'
  reasons: string[]
  operations: number
  categories?: string[]
  counts?: Record<string, number>
  filesStable?: boolean
  treeStable?: boolean
  [key: string]: unknown
}

type Verified = VerificationResult & Required<Pick<VerificationResult, 'categories' | 'counts' | 'filesStable'>>
type DeskScript = (DeskScriptAction | string)[]
type Operation = { operationId: string; kind: string; itemId?: string | null; args: DeskRecord }
type RunResult = {
  end: DeskRecord | null; effects: DeskRecord[]; exitCode: number | null
  signal: string | null; killed: boolean; finish: DeskRecord | null
}
type PrivateChild = DeskRecord & { done: Promise<RunResult> }
type Opportunity = { slotRef: string; offer: DeskRecord; enter: DeskRecord; proof: DeskRecord } & (
  | { notEntered: true; skipped?: never; run?: never }
  | { skipped: true; notEntered?: never; state?: string; reason?: string | null; run?: never }
  | { notEntered?: never; skipped?: never; before: DeskRecord; run: RunResult; runApi: PrivateChild }
)

export interface InteractiveFixture {
  env: DeskEnvironment
  base: string
  adapter: {
    attach(): Promise<{ ok: true; handle: string } | { ok: false; code: 'unavailable' }>
    invoke(handle: string, name: string, args?: DeskRecord): Promise<DeskRecord>
    detach(handle: string): Promise<{ ok: true }>
    close(handle: string): Promise<{ ok: true }>
  }
  admin: DeskRecord & {
    verify(): Promise<VerificationResult>
    plan(): DeskRecord
    state(): DeskRecord
    stopGrant(grantRef: string, reason?: string): { ok: true; res: DeskRecord }
  }
  close(): Promise<void>
  [key: string]: any
}

export declare function createEnvironment(options?: { t0?: number; scope?: string }): DeskEnvironment
export declare function runOpportunity(env: DeskEnvironment, options: {
  grantRef: string
  window: DeskWindow
  script: DeskScript
  requestKey?: string
  timeoutMs?: number
  [key: string]: unknown
}): Promise<Opportunity>
export declare function buildOperations(env: DeskEnvironment, script: DeskScript, effects: DeskRecord[], options?: { includeUnconfirmed?: boolean }): Operation[]
export declare function verify(env: DeskEnvironment, options: { before: unknown; operations: unknown[]; timeoutMs?: number; verifierScript?: string }): Promise<Verified & { treeStable: boolean }>
interface HostEnvironment extends DeskEnvironment {
  advance(ms: number): never
  advanceTo(ms: number): never
  trustDir: string
}
export declare function createHostEnvironment(options: { base: string }): HostEnvironment
export declare function createInteractiveFixture(options: { env: DeskEnvironment; options?: Record<string, unknown> }): InteractiveFixture
export declare function openFrontFixture(options: { context: unknown; restoreBase?: string; options?: Record<string, unknown> }): InteractiveFixture & { readonly ticks: number }
export declare function readClosedVault(options: VaultConfig): { value: VaultValue; epoch: string; stamp: string }
export declare function verifySealed(options: Record<string, unknown>): Verified
type Failure = { ok: false; code: string }
type Work = { itemId: string; revision: number; version: number; status: 'active' | 'paused' | 'done' }
type WorkWrite = { response: Failure | ({ ok: true; unchanged?: boolean } & Work); dirty: boolean }
type ReadContext = { readHead: Map<string, DeskRecord> }
export declare const workspace: {
  list(state: DeskRecord): { ok: true; items: (Work & { title: string })[] }
  read(state: DeskRecord, args: DeskRecord, context: ReadContext): Failure | (Work & { ok: true; title: string; text: string; headRevision: number })
  create(state: DeskRecord, args: DeskRecord): WorkWrite
  save(state: DeskRecord, args: DeskRecord, context: ReadContext): WorkWrite | WorkWrite['response']
  setStatus(state: DeskRecord, args: DeskRecord, context: ReadContext): WorkWrite | WorkWrite['response']
}
type Scheduled = Failure | { ok: true; slotRef: string }
type Decision = Failure | { ok: true; result: string; reason?: string }
type Entry = { ok: true; result: 'accepted'; runId: string; leaseSeed: DeskRecord } | { ok: true; result: 'denied'; reason: string }
export declare const Scheduler: new (options: DeskRecord) => DeskRecord & {
  schedule(grantRef: string, window: DeskWindow, requestKey: string): Scheduled
  revise(slotRef: string, seq: number, window: DeskWindow, requestKey: string): Scheduled
  stop(target: string, reason: string, requestKey: string): Decision
  offer(slotRef: string, seq: number): Decision
  enter(slotRef: string, proof: unknown): Entry
  claimRun(slotRef: string, runId: string): Failure | { ok: true }
  finish(runId: string, outcome?: string, reason?: string | null): Decision
  resolve(slotRef: string, verdict: unknown, requestKey: string): Failure
  decline(slotRef: string, requestKey: string): Decision
  get(slotRef: string): DeskRecord | null
  list(scope?: string | null): DeskRecord[]
  events(slotRef?: string | null): DeskRecord[]
  scopeBlocked(scope: string): boolean
  guard(): boolean
  tick(): void
  close(): void
}
export declare function privateDesk(options: VaultConfig & DeskRecord): {
  opportunity(ticket: unknown): DeskRecord & {
    prepare(name: string, args?: DeskRecord): { operationId?: string; run(): Promise<DeskRecord> }
    invoke(name: string, args?: DeskRecord): Promise<DeskRecord>
    revoke(): void
  }
}
export declare function vault(options: VaultConfig & DeskRecord): {
  provision(archive?: DeskBuffer): void
  switchAccess(enabled: boolean): string
  current(epoch: string): boolean
  archive(): DeskBuffer
  access<T>(epoch: string, phase: string, action: (data: VaultValue) => { result: T; dirty?: boolean }): T | { ok: false; code: 'forbidden' }
}
export declare function seal(text: string, key: DeskBuffer, scope: string): string
export declare function unseal(raw: string, key: DeskBuffer, scope: string): string

type DeskRecord = Record<string, any>
type DeskBuffer = typeof globalThis extends { Buffer: { prototype: infer B } } ? B : Uint8Array
type VaultPaths = { root: string; control: string; replica: string }
type VaultConfig = VaultPaths & { scope: string; key: DeskBuffer }
type VaultValue = { format: 'private-desk/v1'; state: DeskRecord; pending: DeskRecord }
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
export declare function offerSlot(env: DeskEnvironment, slotRef: string): Decision
export declare function issueProof(env: DeskEnvironment, slotRef: string, overrides?: DeskRecord): Readonly<DeskRecord>
export declare function enterSlot(env: DeskEnvironment, slotRef: string, proof?: DeskRecord | null, overrides?: DeskRecord): { res: Entry; proof: DeskRecord }
export declare function reopenScheduler(env: DeskEnvironment): InstanceType<typeof Scheduler>
export declare function startPrivateChild(env: DeskEnvironment, options: {
  slotRef: string
  runId: string
  script: DeskScript
  fault?: unknown
  onWaiting?: (api: DeskRecord, message: DeskRecord) => void
  timeoutMs?: number
  evidenceFile?: string
}): PrivateChild
export declare function seedItems(env: DeskEnvironment, items: { title: string; text: string }[]): Promise<string[]>
export declare function stageOnlyWrite(env: DeskEnvironment, options: {
  action?: string; args: DeskRecord; readItemId?: string | null
}): Promise<{ operationId?: string; res: DeskRecord }>
export declare function classify(script: DeskScript, effects: DeskRecord[], before: unknown, end: unknown): { labels: string[]; perEffect: DeskRecord[] }
export declare function snapshotState(env: DeskEnvironment): DeskRecord
export declare function snapshotValue(env: DeskEnvironment): VaultValue
export declare function grantOf(env: DeskEnvironment, grantRef: string): Readonly<DeskRecord> | null
export declare function schedulerLabels(slot: DeskRecord | null, enterResult?: DeskRecord | null): string[]
export declare function invokeVerifier(handle: unknown, options?: { timeoutMs?: number; verifierScript?: string }): Promise<Verified>
