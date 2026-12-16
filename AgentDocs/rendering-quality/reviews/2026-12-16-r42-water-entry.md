# R42 单一水面入口评审

Review · completed · 2026-12-16 · 架构自审，执行处理。
[阶段计划](../plans/2026-12-16-r42-water-entry.md) · [ADR-0268](../../../Documentation/SceneGIS/Decisions/ADR-0268-water-centerline-entry.md) · 沿用 SGP-0017，无待决讨论。

## 结论

- P1 fixed，执行。删除兼容类，三组 Specs 与本地手工示例均使用统一构造方式。引擎、根入口、开发及发布包均已移除旧导出。
  声明含 `SceneGISWaterSurface.Centerline`。项目内产品代码和调用方不再引用旧类。
- P2 accepted，架构。负责人确认无需保留兼容入口。外部调用方须按 ADR-0268 更新构造器、参数层级及类型。
  既有局部与世界坐标、水位、裁剪、拾取、共享模拟和资源管理保持不变。

`npm run build-release`、`npm run build-ts`、`npm run tsc` 成功，ChromeHeadless 发布构建
WaterCenterline、WaterSurface、ProfileUnderwater、ScreenWaterEffects 共 62 项通过。
使用项目开发服务在 Chrome 验证球面与平面河道、曲面湖泊和局部水面。
四页水面均就绪且无页面或 GL 错误，河道切换独立风浪后可正常重建。确认通过。
