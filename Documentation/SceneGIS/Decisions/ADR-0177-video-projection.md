# ADR-0177: Shared observer passes and SDR video projection

## Status

- Approved for phased implementation, 2026-10-21.
- Owner: current task architecture self-review.
- Plan: [video projection](../../../AgentDocs/video-projection/plans/2026-10-21-extension.md).
- Related: ADR-0176, ADR-0161, ADR-0030; SGP-0065.

## Decision

Viewshed and VideoProjection are independent public PostProcessStage consumers of
one private observer state / coordinator and shared GLSL reprojection / visibility
function. Independent selection, content protection and native depth derivation
retain the existing observer contract. Each instance owns its depth target; solar
shadows and borrowed geometry remain separate. Scene.js only dispatches the shared
coordinator through SGP-0065. Planar Surface and S3M consume the shared FrameState
observer list. No implicit projection or cross-World reuse is allowed.

VideoProjection borrows an HTMLVideoElement. Playback, seeking, network and audio
belong to the caller. A new media frame requests rendering and uploads during the
next actual render; identical frames are not uploaded at display refresh rate.
Destroy releases only owned texture, callbacks, events and observer resources.
Video and observer coverage readiness are independent; missing either preserves
the original picture. Dynamic occluders still capture on actual rendered frames.

The first version composites SDR video after exposure / tone mapping with explicit
opacity, preserving target alpha and treating black as content. It is a display
overlay, not a physical light. Media aspect and UV orientation are separate from
observer FOV and depth resolution. Transparent transmission and transparent
receivers are excluded. The native user stage runs after transparent composition;
therefore a transparent foreground pixel above an opaque receiver can be covered
by this overlay. This is an explicit first-version limitation, verified by a GPU
test, not an optical transmission claim. Correct foreground recomposition remains
outside this display-overlay contract.
Multiple stages follow native collection order. No observer capture deduplication
or static-depth cache is introduced without a complete invalidation contract.

## Consequences and validation

Additional observer draws and video uploads are explicit per-instance costs.
Depth resolution, source LOD and thin geometry bound precision. Validate both
Worlds, offscreen occlusion, media lifecycle, orientation / aspect / color, shadow
coexistence and resource destruction. Existing Viewshed regressions gate the
shared extraction. Public API requires full build and generated types checks.
SDK integration, optical calibration, 360-degree and physical illumination are
separate work. Final rendering acceptance belongs to the project owner.

## P2 API and media contract

`SceneGISVideoProjection` composes ObserverState. Geometry and source parameters
match Viewshed; mutable media, opacity and flipY are separate from FOV. Contain
media aspect without stretching, leave letterbox regions intact. Texture handles
HTML top-left input; flipY is an additional presentation flip. The caller owns
playback / CORS / streams. Require native video frame callbacks; do not emulate
them with unconditional frame uploads. Media failures stop notifications until
source replacement or reload. Seek, load and resize events invalidate media;
callback generation rejects obsolete notifications after replacement/destruction.

Separate videoReady, analysisReady and projectionReady from inherited ready.
Expose cumulative upload counts / RGBA bytes and latest CPU submission times,
without claiming GPU timings. See [VideoProjection](../VideoProjection.md).

## 2026-11-30 静态图片输入

`SceneGISVideoProjection` 接受借用的 `HTMLImageElement`，与原有 `video` 入口二选一。
图片解码和 URL 由调用方管理。加载事件请求渲染，在渲染内直接以上传源的原尺寸创建或更新
既有媒体纹理。选择图片解码后的像素直接上传，省去 Canvas 和视频帧桥接，也保留原有朝向、
画幅、遮挡、RGB 混合和分段高斯接收。每实例至多持有一张媒体纹理，图片不订阅视频帧回调。
通过 `imageReady`、`loading-image` 及 `imageUploads` 等统计区别媒体状态。
两种源可以显式替换，换源时解绑旧事件，禁用保留纹理，销毁释放纹理并解绑回调。
相机几何、场景调度及片元程序沿用已有实现。新增 upstream-owned files 与 SGP 均无。

## 2026-11-30 径向畸变参数支持

`SceneGISVideoProjection` 新增可选 Brown-Conrady 径向畸变配置 `distortion: { k1, k2 }`
（默认 `{ k1: 0, k2: 0 }`），并支持通过 `projection.distortion` 与 `setView({ distortion })`
更新。`horizontalAngle` 与 `verticalAngle` 继续表示理想针孔视角；启用畸变时，私有
`ObserverState` 按边界反解自动扩边内部深度捕获视锥与黄色视锥引导轮廓，避免桶形畸变
边缘被观察视锥裁切。主投射与分段高斯片元着色器在深度遮挡测试后执行正向径向畸变映射，
并在超过单调可逆半径时丢弃片元以防止边缘回折重影；零畸变时跳过该分支。无新增
upstream-owned files 与 SGP。

## 2026-11-30 边缘羽化与推荐查看视角

`SceneGISVideoProjection` 新增边缘羽化权重 `feather`（范围 `[0, 0.5]`，默认 `0`），在主投射
与分段高斯片元着色器中对媒体 UV 四边做 `smoothstep` 平滑衰减，减弱实景融合边界硬切感。
同时新增可选 `viewCamera: { position, direction, up, fov? }` 配置与 `flyTo(options)` 方法：
设置 `viewCamera` 时切换主相机至推荐融合视角，未设置时自动回退到投射相机自身位姿与视角；
修改 `viewCamera` 不触发观察者深度重捕获。首次调用 `flyTo()` 时自动快照进入前的 `scene.camera` 位置、朝向与 `frustum.fov`（连续调用 `flyTo()` 不覆盖原始快照），通过 `hasSavedView` 暴露状态并由 `restoreView({ duration, restorePose, restoreFov })` 还原且清空快照。无新增 upstream-owned files 与 SGP。
