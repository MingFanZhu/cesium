# 静态图片投射

- 类型：standalone plan
- 状态：completed
- 日期：2026-11-30
- 角色：执行与技术复核
- 决策：[ADR-0177](../../../Documentation/SceneGIS/Decisions/ADR-0177-video-projection.md)、[ADR-0208](../../../Documentation/SceneGIS/Decisions/ADR-0208-gaussian-video-projection.md)
- 复核：[静态图片投射](../reviews/2026-11-30-static-image-projection.md)
- 上游补丁：无

在现有投射阶段增加借用 `HTMLImageElement` 的 `image` 入口。在实际渲染中直接上传解码后的原尺寸像素，复用遮挡、视锥、混合和高斯接收路径。每次使用一个媒体源。标定工具、相机模型和求解均由调用方项目负责。

验收覆盖未就绪和加载失败、真实像素、翻转和画幅、换源和销毁、稳定图片无重复上传、视频兼容性，以及开发构建、发行构建和类型检查。
