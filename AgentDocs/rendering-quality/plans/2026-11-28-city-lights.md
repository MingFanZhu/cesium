# 城市街区海量光源实景验证

2026-11-28 创建，2026-11-29 完成。类型为 standalone plan，状态为 completed。当前任务负责执行与技术复核。依据 [ADR-0213](../../../Documentation/SceneGIS/Decisions/ADR-0213-view-local-light-budget.md) 与[按视角选灯评审](../reviews/2026-11-28-view-light-budget.md)，上游补丁无。

制作可从干净检出启动的确定性夜间街区。道路、建筑、店面、路灯、装饰灯及霓虹均有对应的几何或材质，实际照明使用现有 SceneGIS 公共接口。建筑表面和路面接收局部光照，窗户、招牌和灯罩保留独立自发光。场景按街区合批，可切换规模、预算、灯种和视角。

在同一输入场景验证万灯登记、街面/路口/全城的活跃项、预算为零的真实画面对照、街区缩放和资源销毁。实机记录分辨率、设备与测量条件。页面和 Playwright 用例在版本化的 SceneGIS fixtures，架构与产品代码沿用现有实现。

已交付 16 × 16 个街区与 13,320 个逻辑光源。三类光源的独立受光、全城远景退化、1,024 项满预算、连续移动和缩放后的资源生命周期均有实机覆盖。见[街区页面](../../../Specs/e2e/SceneGIS/fixtures/Rendering/city-lights/index.html)与[验收记录](../reviews/2026-11-29-city-lights.md)。
