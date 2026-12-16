# R40 统一水面技术评审

Review · completed · 2026-12-16 · 架构自审，执行处理。
[阶段计划](../plans/2026-12-16-r40-water-surface.md) · [ADR-0266](../../../Documentation/SceneGIS/Decisions/ADR-0266-unified-water-surface.md) · 复用 SGP-0017，无待决讨论。

## 结论

- P1 fixed，执行。河道只创建一个图元，旧构造签名、拾取身份和风浪借用边界保留。消除跨对象注入。
- P1 fixed，执行。绑定 world 的双世界多边形可独立使用解析波纹或静水。拒绝跨世界、冲突坐标和重复水位来源。
- P2 accepted，架构。保留独立的本地平面轻量几何与区域选级，程序、材质和资源管理共用。可见性切换时仍有同步几何开销。

`npm run build`、`npm run build-ts`、`npm run tsc` 均成功，声明含 Centerline、继承关系和旧类的非空 world、statistics。
ChromeHeadless 相关 Jasmine 100 项通过。river-water 的 Globe / Planar 四项 Playwright 通过，
覆盖水下开关、LOD、独立风浪与移除。检查 Globe 水面近景，河岸与岛孔可见。最终画质由负责人判断。确认通过。
