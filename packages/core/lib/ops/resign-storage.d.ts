export interface ResignResult {
  ok: true
  /** false：只核对过，没有写 */
  write: boolean
  /** 重签成功、但重签前的库副本没删掉时：副本的路径，里面有完整正文，要自己删 */
  backup?: string
  /** 同上：说明原因和副本的名字 */
  note?: string
}

/**
 * 无损重签：memory.sqlite 里的经历、六类事件和 JSONL 逐行、按顺序一致时，只更新库里登记的文件身份（sources）。
 * 不给 write 只核对，用拷到临时目录里的那一份库，目录里不多一个文件。调用前先停掉别的写入。
 * 没有库、对不上、有坏行、拿不到写锁都抛错，库里的经历和事件不动；备份包里的库不签，什么都不动就抛错（code 是 RESIGN_IN_PACKAGE）。
 * 已经打好的库副本会留在记忆目录里，报错里有它的名字。
 */
export function resignStorage(dir: string, opts?: { write?: boolean }): Promise<ResignResult>
/**
 * 命令行入口：成功打印一行 JSON，没做成把原因写到 stderr；设置 process.exitCode 并返回它。
 * 0 一致（加了 --write 就是已经重签好）/ 1 没做成 / 2 用法不对，什么都没做。
 */
export function main(argv: string[]): Promise<0 | 1 | 2>
