# ADR-0274 保留 Cesium 发布历史，按风险分阶段升级

- 状态 accepted，2026-12-18。决策时的 Cesium 基线为 `1.144`。
- 操作步骤和交接模板见[官方版本升级工作流](../UpstreamUpgradeWorkflow.md)。
- 本决策仅涉及维护流程，无 upstream-owned file 改动，无新增 SGP。

## 背景

SceneGIS 在 `scenegis/develop` 持续开发，少量官方文件通过 SGP 接入自有模块。
补丁登记覆盖对上游的直接修改，自有模块还依赖官方内部路径、渲染时序和构建器。
升级需要同时保留两条历史，能定位回归，并让下一次同步从已集成的官方提交继续。

在 `1.144` 到 `1.148.1` 的分析中，官方有 1,149 个提交，沿第一父链可归纳为 185 条主线记录。
两个例子说明了检查点应如何划分。

- `1.145` [移除裁剪距离场](https://github.com/CesiumGS/cesium/pull/13654)，影响
  [平面模型裁剪](ADR-0189-planar-model-clipping.md)和[球面近景精度](ADR-0191-globe-clipping-precision.md)。
  需要按产品行为重新判断 SGP-0068、SGP-0070 的去留。
- `1.146` [拆出 @cesium/core](https://github.com/CesiumGS/cesium/pull/13805)，
  `Cartesian3.js` 等文件移出 `packages/engine/Source/Core`。即使自有文件没有合并冲突，
  旧相对导入仍会失效。依赖迁移与构建验证值得独立完成。

上述版本仅说明决策背景。后续任务从 Git 和基线清单重新确定范围。

## 方案与决定

逐个 cherry-pick 官方提交或将同步压成一个 squash 提交，都会丢失官方 tag 到产品主线的祖先关系。
整体 rebase 会改写已共享的产品提交，增加在途分支的整合成本。只看最终净差异容易漏掉中间版本的语义变化。

保留纯净镜像和长期产品主线。按 release 区间审查第一父链上的 PR 及直接提交，必要时深入内部 commit。
在独立升级分支按风险选择稳定 tag 做真实合并，每个检查点可独立验证和回退，合回时保留祖先关系。
每轮核对全部 active SGP，官方已满足原有契约且通过验证时退役对应补丁。

## 影响与验收

Git 图保留最早分叉，后续合并可利用新的共同祖先。[祖先检查](https://git-scm.com/docs/git-merge-base)
验证官方历史已纳入产品，`.scenegis/upstream-base.json` 继续唯一确定文件所有权。
镜像推进与产品发布互相独立。升级记录保存检查点、审查结论和待办，长期规范不写入单次升级进度。

流程本身无运行时或构建开销。具体升级需验证原生构建与类型、补丁审计、相关 Specs 和 E2E、
可复现画面、资源生命周期、热路径性能及发行包对下游的兼容性。
