# Gaussian 压平和剖切

- 类型：discussion
- 状态：已确认分段高斯
- 维护角色：架构
- 日期：2026-11-30
- 相关决定：[ADR-0175](../../../Documentation/SceneGIS/Decisions/ADR-0175-model-flatten.md)、[ADR-0189](../../../Documentation/SceneGIS/Decisions/ADR-0189-planar-model-clipping.md)、[ADR-0188](../../../Documentation/SceneGIS/Decisions/ADR-0188-segmented-gaussian-migration.md)、[ADR-0208](../../../Documentation/SceneGIS/Decisions/ADR-0208-gaussian-video-projection.md)

## 当前路径

- `SceneGISModelFlatten` 接入网格模型的 `CustomShader`。它使用局部 XY 多边形，支持凹轮廓、孔洞、反向和目标 Z。平面模式用米制世界坐标，球面模式可用给定 ENU 局部坐标系。
- `SceneGISGaussianSegmentedPrimitive` 从 MCI4/GSP 加载并使用 Active Cut、Core/SH 图集和 Worker 排序。`SceneGISGaussianStreamVS` 从 Core 页解码中心、旋转和尺度，再投影协方差。颜色、导航深度与视频投射遮挡可以共用片元裁剪判定。导航深度是既有 billboard 深度近似，视频投射使用沿射线的最大密度位置。
- Cesium 的 `GaussianSplat3DTileContent` 将 glTF/SPZ 交给瓦片集共享的 `GaussianSplatPrimitive`。瓦片范围裁剪可以影响原生遍历，跨过剖切面的单个高斯仍由独立的 `PrimitiveGaussianSplatVS/FS` 绘制。网格的 `CustomShader` 无法进入这条路径。

## 建议的顺序

1. 先支持可交互的剖切平面。沿用 `ClippingPlane` 的有向半空间语义，先把平面变换到高斯绘制使用的局部坐标系。对相交高斯用片元位置判定，避免以中心筛掉整个高斯时拖动边界出现跳变。分段路径可以先验证现有最大密度位置近似是否适合剖切，画面、深度拾取和投射遮挡共用同一判定。高斯数据没有网格截面可直接封口。
2. 再做多边形压平。复用网格压平的局部 XY、孔洞和反向契约，将命中的高斯中心放到目标高程，同步沿平面法线压缩协方差。按变形位置排序，并让受影响的层级选择和绘制包围体覆盖新位置。内部 LOD 裁边继续以源中心判定，避免相邻覆盖槽重新出现重叠或缺口。
3. 要支持多边形剖切或第二种数据格式时，再接对应渲染器和裁剪语义。原生高斯 3D Tiles 还需验证瓦片遍历和片元剖切一致，并对上游接缝登记 SGP。

PlayCanvas 的 [Gaussian Shader 文档](https://developer.playcanvas.com/user-manual/gaussian-splatting/building/custom-shaders/)
也将中心、旋转和尺度操作放在顶点阶段，将覆盖范围内的 alpha 操作放在片元阶段。
这一分工可作为对照，实际排序、包围体和资源管理沿用本仓库的路径。

## 验收要点

- 用同一个大高斯测试剖切面穿过高斯时，保留侧仍有颜色，裁掉侧的颜色、拾取命中和视频遮挡均消失。验证移动平面、图元变换、球面 ENU 和大坐标平面。
- 用层叠高斯和相距较大的目标高程验证协方差、透明叠加顺序、视锥边界和 LOD。检查洞内、边界、反向及关闭后的恢复。用真实场景对照正视与斜视画面。
- 记录启用和禁用时的 draw、纹理与 Worker 开销。使用现有绘制命令及图集，单平面可用 uniform 表达。

负责人确认只接入 `scene.mcl.json`，沿用 3D Tiles 的 API 形态。
后续按[分段高斯剖切与压平](../plans/2026-11-30-spatial-edits.md)执行。
