# ADR-0266 统一水面输入与图元

- 2026-12-16，accepted。补充 [ADR-0179](ADR-0179-regional-curved-water.md)、[ADR-0180](ADR-0180-directed-river-surfaces.md) 与 [ADR-0265](ADR-0265-regional-water-topology.md)。
- 复用 SGP-0017，未修改上游文件。
- 兼容子类和旧入口保留决定已由 [ADR-0268](ADR-0268-water-centerline-entry.md) 取代，其他几何输入与分层约定继续生效。

## 决定

原河流图元向第二个水面实例注入自身、网格和模拟，拾取与销毁必须跨对象协调。
统一由 `SceneGISWaterSurface` 表示水体。水池、湖泊无需类别字段。提供 world 时按该实例选择
Globe 的 ECEF 或 Planar 的米制坐标，使用单位矩阵。多边形定义恒高或逐点水位，
可选 centerline 则提供有序水位、全宽和速度，多边形在此时仅限界。显式拒绝冲突的水位来源。

保留无 world 的局部 XY 刚体模式与旧显式 ellipsoid 入口。`SceneGISRiverSurface`
作为兼容子类转换顶层参数，仍可作为拾取对象。几何输入在构造时复制。
可选风浪由应用持有。非河道且无风浪时使用解析法线，可设置零波幅；
此时区域选级只需满足曲率精度，局部平面继续使用单份几何。

## 边界与验证

公共图元协调几何、时间、水下与生命周期，私有 WaterRenderer 管理绘制命令和图元资源，
WaterMaterial 统一组装程序与绑定纹理。保持 Scene 的共享捕获、单水层限制和河道水流的独立相位。
没有新的 pass 或上游 hook。[阶段评审](../../../AgentDocs/rendering-quality/reviews/2026-12-16-r40-water-surface.md)
核对双世界、类型、拾取和释放。
