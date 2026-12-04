# Windows 安装性能

## Windows 安装盘内解压（2026-12-04）

安装器调用 Windows 自带的 `tar.exe` 解压内嵌 7z，在安装目录内创建独立的临时目录。解压成功、找到应用程序后，使用同卷重命名把顶层目录和文件移到最终位置。这个过程避免了从系统临时目录再次复制整个 `resources` 目录。缺少解压工具、解压失败或目标文件冲突时，会清理暂存目录并转入 electron-builder 原有的解压、合并和重试流程。旧版卸载、增量更新格式和用户数据目录沿用原有机制。

构建时 `patch-package` 为固定版本的 app-builder-lib 增加一个可选 NSIS 钩子，具体安装行为在 `resources/installer.nsh`。升级 electron-builder 时应复核补丁，运行 `npm run test:installer` 和 `npm run test:installer-upgrade`。使用 `node scripts/benchmark-windows-installer.cjs dist/win-unpacked --compare-extraction` 可在独立安装目录中复测两种安装方式。

在同一台 Windows 机器上，直接使用同一份 7z 负载测量，原解压和复制阶段耗时 222.43 秒，同卷解压和发布阶段耗时 25.75 秒。新路径解出的 14,965 个应用文件与构建目录逐字节一致。此项计时只覆盖文件部署阶段。

同机完整安装对照使用相同的应用负载和压缩等级 1，每项测量一次。首次安装从 239.308 秒降至 36.078 秒，缩短约 85%。从原安装器覆盖升级到优化版耗时 80.042 秒，包含旧版本的卸载。三次安装均核对了 14,807 个运行时文件、Node 校验和及 SDK 导入，用户数据哨兵在安装、升级和卸载后均保留。原始记录位于 `artifacts/install-speed-iagh9U/results.json`。

## 变更

1.4.5 的发布复制步骤排除 `.d.ts`、`.d.mts`、`.d.cts`、JS/TS 源码映射，以及 node-pty 中不适用于 Windows x64 的预编译文件。运行时 TypeScript、普通 `.map` 资源、文档、许可证、Windows x64 原生组件及功能依赖继续保留。开发用 `runtime/dsh/node_modules` 不受裁剪影响。

固定依赖版本的最终运行时从 27,807 个文件、600,817,723 字节，减至 14,807 个文件、508,557,267 字节；减少 13,000 个文件（46.8%）和 92,260,456 字节。

不改变 NSIS 安装/卸载行为和增量更新格式。直接切换 ZIP 解压会要求关闭 differentialPackage，并改变解压失败处理，因此本轮不采用；旧版本升级仍会先处理旧版完整文件集合。

## 验证方式

- `npm run test:runtime-packaging` 验证真实复制结果、执行发布后的模块、读取资源和保留许可证；同时验证开发依赖未被删除。普通 CI 与发布 CI 均运行。
- 完整构建后执行清单/Node 校验、成品桌面和 DSH 冒烟。
- `node scripts/benchmark-windows-installer.cjs <win-unpacked目录>` 构建独立应用标识的完整负载安装器，使用相同应用和依赖对比全部复制与裁剪复制。先核对锁文件和保留依赖的逐字节一致性，记录首次安装、旧负载升级到新负载、新负载首次安装和卸载耗时；检查数据哨兵保留、安装资源完整和无旧文件残留。
- 基准使用独立 EXE 名称、注册表、安装目录及 APPDATA，不操作现有 ChouYu 安装。原始结果写入 `artifacts/install-speed-*/results.json`。这是单机测量，不能推导所有机器的耗时。

## 本次记录（2026-11-11）

- 新复制测试先在未裁剪实现上因 `index.d.ts should not ship` 失败，修改后通过。
- 类型检查、模块边界检查通过；全量 317 文件、2,385 项通过，17 文件、62 项跳过（120.87 秒）。
- 打包运行时清单验证通过，14,821 个文件；14,811 个保留依赖文件与开发依赖逐字节一致。
- 第一次成品 DSH 冒烟与两项压缩同时执行，失败于 `DSH 控制请求超时（ready）`，继而等待 persistent confirmation 超时。该次失败保留在 `artifacts/installer-diagnosis/speed-dsh-smoke.log`，尚不能归因于负载，需单独复测。
- 同一成品未修改代码，独立 DSH 启动探针 901ms 成功；完整 DSH 成品复测通过（`speed-dsh-smoke-recheck.log`）。复测时仍有一项压缩运行，不能据此确认首次超时原因。
- 首次完整桌面冒烟失败于 `window.__floatingMouseIgnored === false` 的状态等待，日志 `speed-smoke.log` 保留；新成品 `out/main/index.js` 与 `out/preload/index.js` 已与本机正式 1.4.4 成品逐字节比对一致，界面测试失败不作为本次已修复问题。
- 未改变代码的完整桌面复测通过（`speed-smoke-recheck.log`）。
- 完整基线安装实际退出为 0，但校验发现 4 个 ARM64 conpty PE 文件缺失；本机正式 1.4.4 安装也缺少相同文件。7-Zip 列表确认这些归档项采用 `ARM64 LZMA2` 方法。它们不用于 x64，最终规则排除 node-pty 的其他平台预编译文件，保留 win32-x64 和本机 fallback；用最终运行时实际创建 x64 PTY 执行固定 echo 验证通过。
- 旧基线的上述四项缺失显式记录；基准仅对旧负载允许这四项已知差异，新包仍要求全部文件存在、尺寸匹配、无旧文件残留。首次基线未在校验失败前保留时长，不将其估算秒数作为结果；恢复基准会重新测量基线首次安装。恢复命令：`node scripts/benchmark-windows-installer.cjs <新win-unpacked> --resume artifacts/install-speed-<原后缀>`。
- 最终平台裁剪后的全量复核：317 文件、2,385 项通过，17 文件、62 项跳过（114.94 秒）；最终 14,807 文件成品 DSH 完整冒烟通过（`speed-dsh-smoke-final.log`）。
- 完整旧负载覆盖升级到最终精简版 258.710 秒（约 4 分 19 秒），安装后的 14,807 个运行时文件、Node、SDK 导入、无旧文件残留和 APPDATA 哨兵均通过；随后卸载 8.348 秒，数据保留通过。原始结果 `artifacts/install-speed-BvnarG/results.json`。两个比较包使用压缩等级 1，与正式流水线默认压缩不同，不将这一秒数当作所有用户或正式默认压缩包的保证。

## 完整对照结果

同机、相同应用代码和依赖版本、相同压缩等级 1；C 盘临时目录、D 盘独立安装目录，均为完整应用负载。

| 场景 | 实测耗时 |
| --- | ---: |
| 未精简负载首次安装 | 282.007 秒（4 分 42 秒） |
| 最终精简版首次安装 | 185.974 秒（3 分 06 秒） |
| 完整旧负载覆盖升级到精简版 | 258.710 秒（4 分 19 秒） |

首次安装耗时减少 96.033 秒，约 34%。升级后与首次安装后的精简版均完整通过文件清单、Node、SDK 导入及零残留检查；安装/升级/卸载均保留用户数据哨兵。旧基线的四项外平台文件缺失仍按上文明确记录。此次仅作单次同机对照，不属于冷缓存多次统计或正式默认压缩包的通用承诺。最终所有阶段 `verified: true`，日志 `speed-benchmark-final.log`，测试数据哨兵及空目录已清理。
