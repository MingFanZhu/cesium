# 分段 Gaussian 泼溅

## Metadata

- Extension slug: `gaussian-splats`
- Status: completed; 剖切和压平已通过技术验证
- Planning model: extension
- Active extension plan: 无；[已完成剖切与压平](plans/2026-11-30-spatial-edits.md)
- Current phase: 剖切和压平完成
- Active phase plan: 无；[已完成压平](plans/2026-11-30-flatten.md)
- Active standalone plan: [高度雾分层合成，待视觉确认](plans/2026-12-03-transparent-height-fog.md)
- Architecture / execution contact: 本任务
- Last updated: 2026-12-03

## Scope

迁移 segmented-active-cut-v3 渲染、分段 CPU 切片与 authored LOD 导入。
排除 fixed10 加载/切片、训练蒸馏、SDK。保留旧分段二进制数据兼容。

## Engineering links

- Source: `packages/engine/Source/SceneGIS/{Core,Renderer,Scene}`
- Tool: `Tools/GaussianSplatTiler`
- Tool guide: [切片器使用说明](../../Tools/GaussianSplatTiler/使用说明.md)
- Specs: `packages/engine/Specs/SceneGIS` 与工具 Node tests
- Example: [分段高斯泼溅](../../Test/Rendering/分段高斯泼溅.html)
- API: [使用说明](../../Documentation/SceneGIS/GaussianSplats.md)
- Integration branch: `scenegis/develop`
- Current maintenance commit branch: `feature/gaussian-section-flatten`
- ADR: [ADR-0188](../../Documentation/SceneGIS/Decisions/ADR-0188-segmented-gaussian-migration.md)
- SGP: SGP-0067（`Renderer/createUniform.js`）

## Current handoff

旧版大厅画面在默认高度雾开启时出现水平蓝带。两个机位已确认高度雾把近处高斯颜色
按背景距离处理。已修复，见[机位与透明分层验证](discussions/2026-12-03-height-fog-depth.md)。

分段高斯现在线性合成前解码采集颜色。默认 Gamma 2.2 的 LDR 同机位对照和技术验证见
[采集色还原 review](reviews/2026-12-03-capture-color.md)。

2026-11-30：负责人确认范围为 SceneGIS 自有分段高斯，并要求沿用 3D Tiles API。
已接入 `clippingPlanes`、`clippingPolygons` 与 `customShader = SceneGISModelFlatten`。
证据见[剖切 review](reviews/2026-11-30-section.md)、[压平 review](reviews/2026-11-30-flatten.md)。
后续使用真实资产检查大批量高斯选区的画质和响应时间。

2026-11-02：SDK 导航深度反馈已定位为示例与接入说明遗漏 `scene.pickTranslucentDepth=true`。
旧版本示例显式启用；当前引擎深度重放路径仍有效。两个示例及指南已补齐，3 项严格
GPU Specs 与双世界真实滚轮 / 视频 E2E 通过，不改写 Scene 默认或高斯颜色深度。
[导航深度 review](reviews/2026-11-02-navigation-depth.md) 记录原因、SDK 配置与近似边界。

2026-11-02：视频投射扩展由 [video-projection](../video-projection/README.md) 管理，
共享多视角选级与 GPU 视频接收 / 遮挡已完成；
[G3 review](../video-projection/reviews/2026-11-02-g3-gaussian-qualification.md)记录公开 API、
双世界画面与资格。不重做解析加载，不改变 MCI4/GSP、排序源或 SDK。既有工具维护事项保持原状态。

P1 `040e7d72f6`、P2 `e1dc28d796` 已按负责人要求集成到 `scenegis/develop`。
RequestScheduler 临时取消误耗尽加载重试的问题已修复，253 项 Gaussian Specs 通过，
[调度取消 review](reviews/2026-10-23-scheduler-cancellation.md) 关闭 G7。
[切片器文档 review](reviews/2026-10-27-tiler-usage.md) 记录完整参数及坐标处理核对。
[磁盘分块 review](reviews/2026-10-27-bounded-partition.md) 关闭 G11～G13，
82 项工具测试通过，真实 2.14 亿点全量分块/读回通过，RSS 采样峰值约 295 MiB。
最新 [源坐标报告 review](reviews/2026-10-28-source-coordinate-report.md) 关闭 G14～G15，
普通报告新增源 EPSG/offset 与原始注释，20 项相关测试通过。共享工作区误带入其他提交的
构建器与索引已恢复为本次改动；本维护提交完整包含磁盘分块、注释解析、测试、独立使用说明
及交接文档。负责人于 2026-10-28 授权本地提交；未合并到集成分支或推送。
完整实际 LOD 成品未生成。
G10 为已说明的现有普通 raw spool 大坐标 Float32 限制；先局部化可避开该路径精度损失，
直接大坐标输入的实现修复等待范围确认。本次真实 PLY 的采样点为局部坐标，header 含
EPSG 4549 / offset，分块内存错误与大坐标精度无关，定位仍需明确的矩阵配置。
[P2 review](reviews/2026-10-23-p2-rendering.md) 保留原迁移资格与验证边界。
