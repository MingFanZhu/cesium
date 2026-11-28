# 球面云缘的相位重建

- 类型 `phase`，状态 `implementation verified`，日期 2026-11-28。负责角色为架构与执行。
- [扩展计划](2026-08-14-atmosphere-clouds-effects-extension.md) · [ADR-0048](../../../Documentation/SceneGIS/Decisions/ADR-0048-globe-temporal-stabilization-performance-policy.md)

球面中质量每帧追踪四分之一像素。直接追踪的像素与从相邻光线估计的像素在当前合成中使用相同的空间平滑与历史权重。
同机静止视角的相位对齐原始光线比重建结果保留更多云缘梯度，慢速转动后的薄边仍有额外波动。

核对当前重建、历史裁剪与采样网格坐标。参考 Takram 和 yisky 对直接观测与补出的像素分别处理的做法，
在现有邻域和通过遮挡检查的历史中比较光学重建。保持当前几何元数据、云影、追踪预算和 WebGL2 资源布局。
对全分辨率另检查过滤中心。平面世界和未分相位的低质量模式沿用既有策略。

实机对照还定位到最终 TAA 的无几何背景。其截断的三点 Lanczos 权重归一化后仍会移动线性梯度。
在整个 3×3 深度邻域为空时使用能再现线性梯度的三点权重，并验证有几何及轮廓支持的路径。
这一处修正属于两种世界的共同输出阶段。[TAA 决策](../../../Documentation/SceneGIS/Decisions/ADR-0094-temporal-antialiasing.md)

用等相机的静止与慢转镜头同时比较薄边波动及轮廓梯度，检查默认 TAA 的最终画面。
严格 WebGL 用例覆盖冷历史、相位、前景遮挡和无支持区域；保留实际图像供负责人判断。
参考 [Takram resolve](https://github.com/takram-design-engineering/three-geospatial/blob/main/packages/clouds/src/shaders/cloudsResolve.frag)
及 [yisky 云重建](https://github.com/yisky/hillaire-sky-webgpu/blob/main/src/sky/clouds/skypro-wgsl.ts)。

实机与回归结果见[技术评审](../reviews/2026-11-28-cloud-edge-reconstruction.md)。已生成同步对照画面，最终视觉判断由负责人确认。
