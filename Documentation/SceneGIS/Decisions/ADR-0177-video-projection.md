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
