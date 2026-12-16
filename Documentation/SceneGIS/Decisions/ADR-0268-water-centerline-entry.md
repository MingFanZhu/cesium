# ADR-0268 以中心线作为有向河流的唯一构造方式

- 2026-12-16，accepted。取代 [ADR-0266](ADR-0266-unified-water-surface.md) 中保留兼容子类的决定。
- 沿用 SGP-0017。无上游修改。

## 决定与迁移

项目负责人确认移除 `SceneGISRiverSurface`。该子类只搬移参数和收窄两个只读属性的类型。
继续保留它会为同一能力维护两份构造签名、说明和测试。
从源文件移除该类，由构建流程同步删除引擎、根入口和 TypeScript 导出。

应用改用 `new SceneGISWaterSurface({ world, centerline: { positions, widths, speeds } })`。
岸线掩码、光学、风浪和水流参数继续放在顶层。水位取自中心线，不能额外指定 height。
拾取返回集合内的水面实例。统一类型也覆盖局部水面，因此 TypeScript 调用方读取 world、
statistics 时使用水面类型的可选声明。无需改变原有几何或波场生命周期。

## 验证

见 [R42 计划](../../../AgentDocs/rendering-quality/plans/2026-12-16-r42-water-entry.md)。
检查两种构建、根入口及声明，运行中心线、水下和光学场景，使用本机开发服务验证双世界示例。
