# C12 平面几何增量更新

- 类型 phase plan，状态 completed，架构与执行自检，2026-12-16
- [总体计划](2026-08-08-planar-content-extension.md)，基线 `ef1b2e8f92`
- ADR-0017 至 0020、0023、0168、0178、0182、[0269](../../../Documentation/SceneGIS/Decisions/ADR-0269-planar-entity-geometry-updates.md)。
  无新增 SGP，无未决讨论，[评审已完成](../reviews/2026-12-16-c12-geometry-updates.md)。

## 目标与步骤

基线中六个几何可视化器各自维护集合、所有权和包围体。静态 Polygon 每次更新仍做边对检查，
展平坐标还丢失孔洞分界。以原生 GeometryVisualizer 及 PolygonGeometryUpdater 的动静分离为参照。

1. 在 engine SceneGIS DataSources Specs 固定拓扑变化、静态复用、样式与动态 Property 的预期。
2. 在同层私有适配器统一集合跟踪、求值与提交、移除和销毁。按原生 Property、实体可见性、
   时间和可变输入失效。保留地形相关中心更新、Path 时间窗口和原有图形校验。
3. 分开几何与实例属性。沿用公开平面 Geometry、普通与贴地 Primitive、Entity 拾取和数据源容器。
   保持锚点池、异步 Model、球面默认路径和已有显式静态合批。
4. 检查 DataSources、WebGL 画面与拾取、资源释放、格式和构建。以相同浏览器、静态图形、
   时钟步进与样本协议对比稳定更新，耗时仅供观察。动态时间、失败重试及局部更新必须保持正确。

## 结果

六个可视化器与数据源校验均已接入。实测暂停事件后同 ID 替换可能没有集合通知，因此补充身份核对与
跨图形重绑定。根据 ADR-0183 校正两条仍禁止原生聚类的旧测试。开发构建与 210 项 Jasmine 通过。
详细的实测口径和边界见评审。
