import assert from 'node:assert/strict'
import test from 'node:test'
import { makeRoleCheck } from '../packages/core/lib/verified-roles.js'

test('交接方向从两方的视角都能核对，互换名字或改成归还时拒绝', () => {
  const evidence = '在资料室里周鸣把门卡借给林琪。'
  assert.ok(makeRoleCheck('林琪向周鸣借了门卡')(evidence))
  assert.ok(makeRoleCheck('周鸣把门卡借给林琪')(evidence))
  assert.equal(makeRoleCheck('周鸣向林琪借了门卡')(evidence), false)
  const seal = '漆棠把图章借给翟朔。'
  assert.ok(makeRoleCheck('当初是漆棠把图章借给翟朔的吗')(seal))
  assert.equal(makeRoleCheck('当初是翟朔把图章借给漆棠的吗')(seal), false)
  assert.equal(makeRoleCheck('林琪把门卡借给周鸣')(evidence), false)
  assert.equal(makeRoleCheck('周鸣把门卡还给林琪')(evidence), false)
})

test('明确交接双方时同一段中要有该方向的交接，两个名字分散出现也不够', () => {
  const check = makeRoleCheck('馆员把水壶递给志愿者')
  assert.equal(check('馆员读过这本书，志愿者整理了一张名单。'), false)
  assert.equal(check('志愿者把水壶递给馆员。'), false)
  assert.ok(check('志愿者从馆员手中接过水壶。'))
  assert.ok(makeRoleCheck('我收到姐姐寄来的信')('姐姐把纸条和信一起寄给我。'))
  assert.ok(makeRoleCheck('在大厅的那把雨伞')('一个普通的句子'))
  const loan = makeRoleCheck('小何把雨伞借给小杜用')
  assert.ok(loan('小杜向小何借了一把雨伞。'))
  assert.equal(loan('小杜把一把雨伞借给小何用。'), false)
  assert.equal(loan('档案室里。'), false)
  assert.ok(makeRoleCheck('周鸣把白伞借给林琪')('当晚周鸣将白伞借给了林琪使用。'))
  assert.equal(makeRoleCheck('小张把钥匙递给小吴')('小张把门卡递给小李以后小李又把钥匙递给小吴。'), false)
  assert.equal(makeRoleCheck('管理员把钥匙递给同事')('管理员把门卡递给同事，后来把钥匙递给了护士。'), false)
})
