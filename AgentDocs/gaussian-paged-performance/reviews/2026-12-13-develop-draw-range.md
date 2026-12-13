# 分页高斯分视锥实例区间评审

2026-12-13，Architecture Agent，评审 `approved`，目标为 `scenegis/develop@330b9373dc` 上的[分视锥范围接入](../plans/2026-12-13-develop-draw-range.md)。[交接](../README.md) · [ADR-0217](../../../Documentation/SceneGIS/Decisions/ADR-0217-paged-gaussian-global-roots.md)。

设计范围已确认。下文保留执行交接时的状态。[架构复核结论](#架构复核结论)包含实测反例与风险处置。

## 执行记录

2026-12-13，Execution Agent。基线与当前 HEAD 均为 `330b9373dcbb0ae14c29f673d50662b548891f15`。实现与功能验证可复核，评审保持 `pending`。[验证过程与偏差](../plans/2026-12-13-develop-draw-range.md#执行证据)。

- 共享构界与组扫描保留原前缀，新增受限的远端起点。分视锥的实际投影和已发布排序相机参与计算。两个原顶点缓冲只由图元释放。前向派生命令用本次实例数量及 VAO，拾取和其它路径沿用正式命令。
- `npm run build` 通过。`Build/CesiumUnminified/index.js` 的 SHA-256 为 `0573f1b1dc3107890ea89c50ddfcdca467facc80697ce60dec07f6497b8308e9`。`npm run test -- --includeName SceneGISGaussianPaged --browsers ChromeHeadless --failTaskOnError --suppressPassed` 通过 83/83 项，本期新增 5 项。其中真实 WebGL2 单集合验证了 RGBA 相等、同一实例缓冲的两处偏移、切回、空命令、销毁和构造失败清理。着色颜色的性能与动态换集仍由架构阶段测量。
- 四份代码及 Spec 的定向 ESLint 和七份文件的定向 Prettier 通过，三份文档的定向 markdownlint 通过。全量 AgentDocs markdownlint 退出 0，Prettier 退出 1，报告 714 份历史格式差异，本期文档未命中。Git 差异与文件空白检查通过，官方基线所有权和构建产物忽略规则已核对。
- 仅三个产品文件、原 `SceneGISGaussianPagedDrawPrefixSpec.js` 及三份协作文档。无 upstream-owned 文件、SGP、清单标记、配置、依赖或手工生成物变更。无额外产品人工 gate。未暂存、未提交、未推送。

## 架构复核结论

2026-12-13，Architecture Agent。`approved`。只接入主视图的分视锥实例区间。保留前缀末尾，补充起点。对不适用的路径保留原行为。详见[主线实测](../plans/2026-12-13-develop-draw-range.md#主线实测)和 [ADR-0217 的实例区间](../../../Documentation/SceneGIS/Decisions/ADR-0217-paged-gaussian-global-roots.md#分视锥内的实例区间)。

- 确认点中心裁剪早于展开。远端判定依赖实际投影、当前眼变换和已发布的排序方向。后继键严格大于上界才跳过整组，量化只可能少跳。发布切换后按每次绘制重算。原始命令、点位、索引、透明顺序和统计不变。
- 已审阅两缓冲的所有权转移、部分构造失败、零偏移切回和空命令。派生命令在每次拷贝原命令后才应用本次 VAO。主线 83 项分页测试通过，另以 `npm run test -- --production --includeName "/SceneGISEnvironmentEffects.*paged/i" --browsers ChromeHeadless --failTaskOnError --suppressPassed` 验证接收端，7/7 通过。实机帧中的起点、原末尾和共享绑定均符合预期。
- 该决策依据同一发布的像素对照及严格可证的无效实例减少。两地独立运行中的整场 GPU 和更新耗时均有反例。未发现帧间隔或更新 P95 两对同向且均超过组内较大波动的退化。这个判据不能证明性能等价。没有证据承诺 FPS 提升、连续浏览画质始终相同或解决细节更新延迟。

### RANGE-1 测绘院更新长尾

中等风险，Architecture Agent，处置 `accepted`。两对更新 P95 分别增加 16.3、268.2 ms。第 4 趟在六秒内只完成 6 次选层，前三趟各 12 次。两次选层耗时达 1,342.5 / 1,630.5 ms。排序 19 的相机输入至第 395 帧实绘为 537.2 ms，其中送排前 12.7 ms，Order Worker 在 `_sort_pool` 调用两侧测得 487.9 ms。属性最后一次写入在实绘前 4 帧。最后一个偏移 VAO 已在第 335 帧使用。排序 18、20、21 也分别耗时 362.1、328.6、326.0 ms。排序计时为经过时间，包含可能的调度等待。没有数据确定变慢的原因。

核查 3 秒样本。`chy-4-b/chy-a/frame-367.png` 左侧楼面和画面右缘比 `chy-3-a/chy-a/frame-364.png` 模糊。前者仍使用集合 17、排序 18，后者为集合 20、排序 21。另一次 B 的 `chy-1-b/chy-a/frame-356.png` 采用集合 21、排序 22，楼面较清楚。对较糊的一帧按实际矩阵与旧排序重新求界，近分视锥允许的键上界为 110.58189，后继组首为 110.95264，最多可略去 889,029 项，实际略去 843,750 项。远分视锥仍从零绘制 1,216,566 项。这一帧的区间没有移除可通过中心测试的点。不同发布的图像不能作为同集合的像素对照。保留更新延迟和局部模糊的记录，未改变选层、调度或预算。

### RANGE-2 提交开销和适用范围

低风险，Architecture Agent，处置 `accepted`。高淳两对输入至提交 P95 从 4.3 增至 4.4 ms，超过本次组内波动，代价为 0.1 ms。四趟 B 实际新增 50 / 47 / 15 / 16 个 VAO，未分配第二份实例索引。帧提交约 60 Hz。测试限于单设备和既定预算。若变更中心测试、排序键或变换，应按 ADR-0217 复查边界并保留同发布对照。

三个实现文件、一个 Spec、ADR-0217 与三份 AgentDocs 均为 SceneGIS 自有。无上游文件或 SGP 变更。无独立人工验收项，无待修复发现。
