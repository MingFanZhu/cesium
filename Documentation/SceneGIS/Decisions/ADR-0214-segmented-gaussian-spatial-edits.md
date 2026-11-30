# ADR-0214 分段高斯剖切与压平

- 状态：active
- 日期：2026-11-30
- 相关：[ADR-0188](ADR-0188-segmented-gaussian-migration.md)、[ADR-0208](ADR-0208-gaussian-video-projection.md)、[ADR-0175](ADR-0175-model-flatten.md)、[ADR-0189](ADR-0189-planar-model-clipping.md)
- SGP：无

`SceneGISGaussianSegmentedPrimitive` 与网格 3D Tiles 接受同名裁剪属性和相同类型的
集合。接入现有 owned Gaussian draw，不进入网格 Model pipeline。复用投射在
footprint 内求最大密度位置的近似。主画面、导航拾取和 observer 深度在同一代表点裁剪。
集合按 Cesium 单 owner 生命周期处理。Plane 集合的附加矩阵相对于图元有效源坐标系。
Polygon 保持平面世界 XY 或球面世界 ECEF 的设置方式。压平沿用
`SceneGISModelFlatten` 的调用方所有权和选区契约，变形实现由后续阶段细化。

用户配置引入按需的 Shader 路径。维持单个分段绘制命令，沿用 GLSL 构建和原有连接点。
剖切边表示对已有密度的筛选，断面取决于采集的高斯。
