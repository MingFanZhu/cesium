# 分段高斯采集色还原

- 类型：standalone plan
- 状态：completed
- 日期：2026-12-03
- 维护角色：Architecture / execution
- 依据：[ADR-0188](../../../Documentation/SceneGIS/Decisions/ADR-0188-segmented-gaussian-migration.md)、[延迟显示约定](../../../Documentation/SceneGIS/Decisions/ADR-0161-unified-opaque-deferred-direction.md)、[高斯视频投射](../../../Documentation/SceneGIS/Decisions/ADR-0208-gaussian-video-projection.md)
- SGP：无
- 验证：[采集色还原评审](../reviews/2026-12-03-capture-color.md)

## 实施与验收

同一 MCI/GSP、相机和 300 万点预算下，默认 Gamma 2.2 的 LDR 画面比 1.141 亮。
旧分段着色器直接输出采集 RGB，当前延迟路径在透明合成后执行线性到显示的转换。

1. 在高斯进入线性合成前解码采集 RGB。保留 SH 求值、颜色乘子、裁剪边色与视频混合的现有先后次序，以及原有逐片元 alpha 和深度。
2. 用严格 WebGL 回归检查中间调及半透明混合，沿用既有深度和资源释放用例。
3. 同机位打开真实数据，比较默认显示设置下的修复前后与 1.141，记录点数和帧耗时。
