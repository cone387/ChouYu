# ChouYu 1.4.11 预发布验证

发布说明见 [v1.4.11](releases/v1.4.11.md)。本版包含 `v1.4.10` 之后的 11 项既有改进（工作日志 S3 同步、逾期重复任务聚合与当前系列一键完成、Windows 安装卷解压优化、退出托盘与落盘优化、全站 CSS 间距/圆角令牌化与三份页面 UI 规范）以及 2026-12-12 完成的 P0–P3 全轮迭代（活动页深浅色视觉复核与窄窗下拉修复、A2UI 可组合阅读区块、Agent 自主回查重复读取补正、工作日志脱敏 URL 与 Git 仓库/分支上下文、ChouYu 聊天快捷栏实时状态与晨报 `#contact-task?` 跳转修复、三份 UI 规范待确认项收敛、前端路由拆包、会话 FTS5 全文检索索引、DSH 测试时序加固与 `database.ts` 拆分）。

## 本地验证结果（macOS，2026-12-12）

- [x] `git diff --check`：通过。
- [x] `npm run typecheck`（`typecheck:node` + `typecheck:web`）：通过。
- [x] `npm run check:boundaries`：通过。
- [x] `npm run build`：通过；主入口 JS `1,264 kB → 326 kB`，零 `> 500 kB` chunk 警告。
- [x] `npm test -- --maxWorkers=4`：330 文件 / 2,464 项通过，19 文件 / 78 项跳过；8 文件 / 18 项失败均为 macOS 平台按架构不支持的 DSH（Windows 专属）测试，非 DSH 用例零失败（含加固后的 `runtime-lifecycle.test.ts` 14/14 通过）。
- [x] `node scripts/smoke-electron.js --journal`（含 `CHOUYU_JOURNAL_ARTIFACTS=temp/journal-shadows-20261212` 视觉复核）：通过；覆盖 `journal.db` v13 迁移与未来版本拒绝、深浅色阴影可见性及 560px 下 `.journal-more` 不越界断言。
- [x] `node scripts/smoke-electron.js --result-designer`（含 `CHOUYU_SMOKE_ARTIFACTS=temp/a2ui-groups-20261212`）：通过；覆盖 6 分节 `stack`+`columns`+`tabs`+`disclosure` 真实预览交互与四环境截图（`adaptive-composed-{375,1024}-{light,dark}.png` 已人工复核）。
- [x] `node scripts/smoke-electron.js --navigation`：通过（覆盖懒加载路由切换与保活）。
- [x] `node scripts/smoke-electron.js --storage-scale`：通过（应用库 v3 FTS5 trigram 索引，50,000 条消息搜索 `25.48 ms → 0.78 ms`）。
- [x] `node scripts/smoke-electron.js --assistant-routines`：通过（并捕获修复 `ContactMarkdown` 拦截 `#contact-task?` 跳转链接的回归问题）。
- [x] `node scripts/smoke-electron.js --task-scheduling`：通过。
- [x] `node scripts/smoke-electron.js --reminders`：通过。
- [x] 隔离真实模型复测（`node scripts/test-contact-model.cjs --autonomy --engine=native --model=as-glm-5.2`）：r1 复现重复读取触及 6 轮上限，补正后 r2 规划与正文均顺利完成且无重复前缀，人工核对符合避开旧方向要求（仅字面正则未逐字命中书店反证原词，详录见 [真实模型实测](agent-autonomy-model-acceptance-20261027.md)）。

## 待云端与正式发布阶段完成

- [ ] 推送提交并确认主干 CI（`windows-latest` 全量单测含 DSH、安全检查、运行时打包、记忆评估与完整 Electron 回归）全绿。
- [ ] 打 `v1.4.11` 标签并确认 `release.yml` 产出 Windows EXE 与 macOS ZIP 安装包、SHA-256 与更新清单核对一致。
- [ ] 在 Windows 实机/干净环境补充 DSH 真实模型复测、真实系统休眠/锁屏恢复验证与安装包升级复核，并将最终 Release 链接与资产摘要回填本页。
