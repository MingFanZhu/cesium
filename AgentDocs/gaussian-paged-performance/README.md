# 分页高斯加载与切片

本目录记录 `scenegis/develop` 上正式分页高斯的维护工作。产品契约见 [ADR-0217](../../Documentation/SceneGIS/Decisions/ADR-0217-paged-gaussian-global-roots.md)。

2026-12-24，执行角色。[单段 Range 兼容](plans/2026-12-24-single-range.md)为 `completed` 的 `standalone` 计划，已通过[实现复核](reviews/2026-12-24-single-range.md)。[分页文件读取](../../packages/engine/Source/SceneGIS/Scene/_private/Gaussian/Paged/)在多段不可用时按文件限流，见[部署约束](../../Documentation/SceneGIS/Decisions/ADR-0217-paged-gaussian-global-roots.md#单段-range-兼容)和[专项测试](../../packages/engine/Specs/SceneGIS/Scene/Gaussian/SceneGISGaussianPagedSingleRangeSpec.js)。当前无活动阶段、开放讨论、未解决评审、新增 SGP 或 Sandcastle 改动。

2026-12-13，Architecture Agent。[主视图分视锥实例区间](plans/2026-12-13-develop-draw-range.md#主线实测)为 `completed` 的 `standalone` 计划，[架构评审](reviews/2026-12-13-develop-draw-range.md#架构复核结论)为 `approved`。在原排序上跳过整组不可见实例。高淳少提交约 37%，测绘院约 24%。测绘院保留一次选层及排序长尾的风险记录。未认定整场帧率或细节时延改善。当前无活动阶段、开放讨论、待解决评审或新增 SGP。

[分页绘制源码](../../packages/engine/Source/SceneGIS/Scene/_private/Gaussian/Paged/) · [区间测试](../../packages/engine/Specs/SceneGIS/Scene/Gaussian/SceneGISGaussianPagedDrawPrefixSpec.js) · [绘制契约](../../Documentation/SceneGIS/Decisions/ADR-0217-paged-gaussian-global-roots.md#分视锥内的实例区间)。本次不涉及 Sandcastle。

[小资产整文件读取](plans/2026-12-11-small-assets-http-200.md)已通过[架构评审](reviews/2026-12-11-small-assets-http-200.md)。塔基设备房已在同源静态服务上完成验收。
