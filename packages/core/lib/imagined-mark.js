// 想象抽屉的行标记（0.40 起）。
//
// 抽屉（imagined.js）里的每一行都带 imagined: true，正文放在 imagining 里。
// 经历那一侧用这里的判断认出「这是想象，不是经历」：
//   · 读：经历文件（或 SQLite 的 records）里混进一行带 imagined: true 的，按坏行算，不产生经历视图；
//   · 写：addExperience 和写经历的入口拒收带 imagined: true 或 imagining 的输入。
// 这个文件只做判断，不读任何文件，也不引别的模块：经历模块、抽屉模块都能放心引用它。

/** 这一行是不是想象抽屉的行（只认严格的 true）。 */
export function isImaginedRow(row) {
  return Boolean(row && typeof row === 'object' && !Array.isArray(row) && row.imagined === true)
}

/** 这份输入是不是从想象抽屉来的：带 imagined: true，或者带抽屉才有的 imagining 字段。 */
export function carriesImagined(input) {
  return isImaginedRow(input) ||
    Boolean(input && typeof input === 'object' && !Array.isArray(input) && Object.prototype.hasOwnProperty.call(input, 'imagining'))
}

export const NOT_AN_EXPERIENCE = 'This comes from the imagined drawer and cannot be written as an experience.（这是想象抽屉里的内容，不能写成经历。）'
