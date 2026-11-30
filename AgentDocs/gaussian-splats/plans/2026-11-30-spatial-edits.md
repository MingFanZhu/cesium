# 分段高斯剖切与压平

- 类型：extension plan
- 状态：completed
- 角色：Architecture / execution
- 日期：2026-11-30
- 讨论：[压平和剖切](../discussions/2026-11-30-flatten-and-section.md)
- ADR：[ADR-0214](../../../Documentation/SceneGIS/Decisions/ADR-0214-segmented-gaussian-spatial-edits.md)

范围限定 `SceneGISGaussianSegmentedPrimitive`。共享 3D Tiles 的 `clippingPlanes`、
`clippingPolygons` 和 `customShader = new SceneGISModelFlatten(...)` 调用方式。
保留分段格式、流式预算和绘制调度。

1. [剖切](2026-11-30-section.md) 接入原生裁剪集合，验证颜色、拾取和投射遮挡。
2. [压平](2026-11-30-flatten.md) 复用现有配置和选区边界。验收包括
   视锥内外的实际位移、透明排序、孔洞、反向、LOD 与两 World。

两个阶段分别验证并提交。默认未配置时保留既有程序和资源。最终验证 full build、release、
types 和分段高斯相关回归，不修改 Cesium 原生 Gaussian 3D Tiles。
