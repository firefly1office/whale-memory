import assert from 'node:assert/strict'
import test from 'node:test'
import { makeRoleCheck, asksRecipient, recipientEvidence } from '../packages/core/lib/verified-roles.js'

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

test('接收人空格与交出人、原定接收人分开核对', () => {
  assert.ok(asksRecipient('木牌最后是谁接收的？'))
  assert.ok(asksRecipient('钥匙后来交给了谁？'))
  assert.ok(!asksRecipient('谁把钥匙交还给了失主？'))
  assert.ok(!asksRecipient('原来打算交给谁？'))
})

test('物件与接收人须在同一个交接分句，不能拿另一个人的名字填空', () => {
  const text = '我把扇子交给后台的化妆师，化妆师把号码牌递给了导演。'
  assert.ok(recipientEvidence(text, '化妆师', '扇子'))
  assert.ok(!recipientEvidence(text, '导演', '扇子'))
  assert.ok(!recipientEvidence(text, '导演', '号码牌', '扇子最后是谁收下的？'))
  assert.ok(!recipientEvidence(text, '我', '扇子'))
  assert.ok(!recipientEvidence('我把挂锁交给门卫。', '门卫', '我'))
  assert.ok(!recipientEvidence('包裹被领走了。'))
  assert.ok(recipientEvidence('文员从阿月手里接过登记簿。','文员','登记簿'))
  for (const phrase of ['原计划把木牌递给商贩。','我没有把木牌交给商贩。','把木牌递给商贩了吗？','他把木牌送到货场。']) assert.ok(!recipientEvidence(phrase))
})

test('仅相邻且唯一的物件可补它，双宾语要分清人和物', () => {
  assert.ok(recipientEvidence('刚捡到一个木鱼。我把它递给了合唱队的指挥。', '指挥', '木鱼', '木鱼交给谁了？'))
  assert.ok(!recipientEvidence('刚捡到木鱼和鼓槌。我把它递给了指挥。', '指挥', '木鱼'))
  assert.ok(!recipientEvidence('刚捡到木鱼。那边有人叫我。我把它递给指挥。', '指挥', '木鱼'))
  assert.ok(recipientEvidence('领队交给任虹一卷红带。', '任虹', '红带'))
  assert.ok(!recipientEvidence('领队交给任虹一卷红带。', '领队', '红带'))
})

test('物件相同且接收方明示相反时，角色头衔也能阻止误认', () => {
  const body = '修理员把雕刀递给了刻字师。'
  assert.equal(makeRoleCheck('刻字师把雕刀交回给修理员了吗？')(body), false)
  assert.equal(makeRoleCheck('修理员把雕刀递给刻字师了吗？')(body), true)
  assert.equal(makeRoleCheck('修理员收下的那把雕刀是谁递的？')(body), false)
})
