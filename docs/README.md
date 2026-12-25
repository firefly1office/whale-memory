# 文档

[English docs](en/README.md) · 中文（本页）

## 上手

- [接到你的客户端](connect-zh.md)：MCP（stdio / HTTP）、记忆存在哪、接本机模型、常见问题
- [从一个空文件夹开始](tutorial.md)：做一个记得昨天的聊天程序，换成自己的模型，把记忆搬走。刚学编程也能走完，装好以后不用联网
- [接入指南](integrate-zh.md)：把角色接到你自己的宿主
- [宿主责任边界](host-boundary-zh.md)：库管数据，宿主管人和场合
- [改名说明](renamed-zh.md)：这个库以前叫 whale-memory，已经在用的什么都不用做

## 接之前先看

- [容易踩的坑](pitfalls.md)
- [上限与不保证](limits.md)
- [效果和局限](eval.md)：它能保证什么，不能保证什么；怎么自己复跑评测

## 召回

- [分层记忆与双通道回想](layered-recall-zh.md)：分清「当时怎么想」和「后来怎么想」
- [用本机模型核对召回](local-recall-zh.md)：让一个本机小模型把关，减少误召
- [真向量接入](embed-zh.md)：按语义相似度排序
- [图扩展召回](graph-expand-zh.md)：顺着已经连着的记录多补几条
- [线索表](cue-table-zh.md)：递记忆之前，先看这条消息有没有可能被问到的词

## 她自己的东西

- [音乐会没有开，乐谱却改了](continuity-zh.md) · 用虚构排练看夜间整理能核对什么，以及怎样参与持续学习研究
- [再放一遍](reappraisal-zh.md) · 联想、白日梦与认知重评。引文一字没变，故事怎么就反了？
- [作品稿本](drafts-zh.md)：她写下的那一页，隔天还读得回来
- [自主行动日志](self-actions-zh.md)：她做过什么，谁发起的
- [发起来源判据](action-source-zh.md)：这条动作是别人要她做的，还是她自己做的
- [计划与后果](self-plan-zh.md)：让她自己定的时间真的算数
- [情绪采集](emotion-intake-zh.md)：把「她懂」和「她感到」分开
- [事实键](fact-key-zh.md)：可被取代、但保留历史的事实
- [四本账与信任六档](ledger-zh.md)：关系里的欠账和信任
- [知道不等于说](manners-zh.md)：这件事在这个场合能不能说

## 运维

- [数据目录里的文件](storage-files-zh.md)：哪些必须备份、怎么搬家、哪些能删
- [备份、恢复演练与体检；规模与观测](scale-zh.md)
- [存储后端：JSONL 与 SQLite](storage-backend-zh.md)
- [擦除与审计](erase-audit-zh.md)
- [夜间整理](nightly-consolidate-zh.md)
- [本地只读管理页](admin-zh.md)
- [外发预检](preflight-zh.md)：发出去之前先扫一遍隐私

## 原则

- [只记事实，不记自述](facts-not-self-report-zh.md)
- [哪些是机制保证的，哪些要你自己守](discipline-zh.md)
- [先问再做](consent-before-building-zh.md)：会改变角色处境的功能，先问再上线
- [别用主人的身份对她说话](no-impersonation-zh.md)

## 参考

- [v1 契约](contract-v1-zh.md)：宿主能依赖什么、库承诺不做什么
- [本机 HTTP 服务](../adapters/http/README.md)
- [借鉴与致谢](attribution-zh.md)

## 评测数据与开发记录

[reports/](reports/README.md)：评测结果、实验过程、设计来历和复盘，保存原始数字。用的时候不需要看。

[archive/](archive/)：不再维护的旧文档，留作参考。
