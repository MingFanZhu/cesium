# R42 移除河流兼容入口

Phase plan · completed · 2026-12-16 · 当前任务执行与架构确认。
[总体计划](2026-09-18-rendering-quality-extension.md) · [前阶段评审](../reviews/2026-12-16-r41-water-work.md) · ADR-0266 / 0267，复用 SGP-0017。无待决讨论。

## 范围

负责人确认不再保留独立河流构造器。`002fa5a414` 中该子类只转换顶层字段和收窄只读类型。
引擎三组测试和本机河流示例仍调用子类，仓库内 Playwright 示例已经使用统一入口。

## 步骤与验收

1. 移除类文件，使用现有 WaterSurface 和 centerline 迁移调用，保持 mask、拾取和生命周期语义。
2. 更新指南、架构决定和 JSDoc。保留已有局部坐标与世界坐标几何能力，不新增别名或兼容分支。
3. 完整构建并验证根入口、类型声明、相关 Jasmine 测试。启动开发服务检查实际页面。
4. 独立提交并记录外部直接导入旧类的迁移风险。

## 结果

[评审及验证](../reviews/2026-12-16-r42-water-entry.md)通过。已按 [ADR-0268](../../../Documentation/SceneGIS/Decisions/ADR-0268-water-centerline-entry.md) 移除兼容入口。本地 Test 依仓库约定忽略。
