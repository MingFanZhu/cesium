# ADR-0031：平面影像颜色滤镜

## 状态

- Status：`approved`
- Date：`2026-08-12`
- Decision owners：Architecture Agent
- Related plan：`AgentDocs/planar-surface-styling/plans/2026-08-12-phase-s2-planar-imagery-color-filters.md`
- Related patch：无；upstream-owned files=`0`、SGP=None

## 上下文与源码事实

ADR-0005建立canonical planar imagery runtime与single opaque Surface command。S2前layer只有`show`与`alpha`；
normal render把texture、translation/scale和alpha复制到tile slot，uniform closure只读slot。depth/pick-only pass只重提
最后一次normal render的command。shader key固定为layer count、lighting与normal mode。

Globe的coordinate-independent filter数学可参考，但其default gamma路径调用`czm_gammaCorrect`。当前planar sampled
color space没有该步骤，因此S2只复用`czm_hue`与`czm_saturation`，不宣称与Globe HDR pipeline完全等价。

## 决策

`SceneGISPlanarImageryLayer`增加`brightness`、`contrast`、`hue`、`saturation`、`gamma`、`colorToAlpha`和
`colorToAlphaThreshold`。brightness/contrast/saturation为finite non-negative，hue为finite radians，gamma为
finite positive，threshold为finite `[0,1]`。默认依次为`1,1,0,1,1,undefined,0.004`。invalid constructor/setter在
mutation与notification前抛`DeveloperError`。

`colorToAlpha`只接受undefined或RGB为finite normalized的`Color`，alpha忽略；constructor/get/set defensive clone，
RGB相同赋值为no-op。target存在时，只有`max(abs(rawSample.rgb-target.rgb)) < threshold`才把sample alpha置零；
threshold 0严格不匹配。

每个shown layer始终声明完整uniform set，不增加feature define或shader key。identity defaults由uniform branch精确
跳过。每层顺序固定为raw sample、color-to-alpha、`pow(rgb, 1/gamma)`、brightness、contrast、`czm_hue`、
`czm_saturation`、sample alpha乘layer alpha、bottom-to-top mix。所有layer完成后只运行一次既有terrain lighting。

Surface只在normal render把live layer值复制进per-tile slot。color target使用persistent `Cartesian4`，`w`作为private
enabled sentinel；uniform closure只读slot。setter后的depth/pick replay仍看到旧快照，下一normal render才原地发布。
Filter mutation不release imagery、不改变readiness/tilesLoaded、不发请求、不上传texture，也不替换binding、mesh、VA、
DrawCommand、ShaderProgram或shader map identity。

## 不采用的方案

- 不复用Globe `ImageryLayer`或整段`sampleAndBlend`，避免Earth runtime与default gamma语义。
- 不把非默认filter加入shader key，避免setter触发compile和variant组合爆炸。
- 不做CPU canvas或multipass，避免新增texture/request/framebuffer ownership。
- 不让uniform直接读取live layer，避免depth replay越过normal-render发布边界。

## 兼容性、发布与升级

本决定扩展public layer API，但不改变provider/collection ownership、canonical tiling、request/cache、fallback、
texture-unit预算或terrain lighting。Dev/release/types/docs/installed tarball必须覆盖新属性；Sandcastle只用于人工
best-effort OSM gate，自动化使用本地canvas fixture。

Cesium升级时复核`czm_hue`/`czm_saturation`、builtin dependency scan、persistent `Cartesian4` uniform、fragment
uniform limit、identity branches、shader key、normal/depth replay以及dev/release/npm shader交付。任何颜色空间或默认
像素变化先形成finding，不用`czm_gammaCorrect`静默对齐Globe。

## 验证

- Public contract、defensive clone、RGB no-op与failure atomicity Specs。
- Shader顺序、完整uniform shape、identity bypass与normal-render snapshot Specs。
- 本地real-Context pixels覆盖五个scalar filter、color-to-alpha、multi-layer alpha/order与默认像素。
- 复跑lit terrain qualification，并完成build/types/docs/package/gallery/static/ownership audits。

## 2026-10-21 修订：共享线性渲染管线的影像输入

ADR-0161 统一了 HDR / LDR 的内部线性存储，LDR 输出也执行 `1 / scene.gamma`。
同源 World Imagery 对照确认：原 Planar 缺少输入解码，中灰 128 被输出为 186；
Globe 的 identity 图层则通过 `czm_gammaCorrect` 解码。此前 gamma=1 的测试未覆盖该缺陷。
见 [finding 与验证](../../../AgentDocs/planar-surface-styling/reviews/2026-10-21-imagery-linear-input.md)。

本修订取代上文“不做默认 gamma 解码”的旧前提。raw color-to-alpha、图层艺术 gamma、
brightness、contrast、hue、saturation 仍在显示 RGB 上按原顺序执行；之后逐层使用
`czm_gammaCorrect(max(rgb, vec3(0.0)))` 解码，再执行 sample alpha × layer alpha 的线性混合。
非负限制来自滤镜可能产生负通道、幂函数对负输入未定义；不限制大于 1 的 HDR 值。
图层 `gamma` 仍是艺术滤镜，不能代替由 `scene.gamma` 控制的输入/输出传递函数。

默认影像与 Globe 使用同一 gamma 解码，非默认滤镜仍遵守 Planar 既有作用域，并不宣称
与 Globe 的 `APPLY_GAMMA` 覆盖分支逐像素等价。`baseColor`、Material diffuse 和矢量叠加
保持既有线性输入，不能对最终地表合成色再次解码。透明 Surface 与 opaque capture 共用
相同影像入口；复用 `czm_gamma` automatic uniform，不增加 pass、per-layer uniform、texture、
shader key 或资源生命周期。

## 2026-10-22 修订：以 Globe 现有滤镜顺序为兼容基准

项目负责人明确选择 Cesium Globe 的计算与滤镜/解码顺序，取代上一修订中 Planar
非默认滤镜独立使用显示 RGB 的约定。Globe 源码保持原样，不修正其 gamma=1 的分支跳变。

参考 Cesium 1.144 基线 `6d5d8b1f0725b6f831b336463f4b11c98023427b` 的
`Scene/GlobeSurfaceTileProvider.js` 和 `Shaders/GlobeFS.glsl#sampleAndBlend`：

1. 原始纹理覆盖与 color-to-alpha 判断保持在所有颜色变换之前。
2. 参与当前绘制批次的 READY 影像中，任意 layer alpha 非零且 gamma 非默认，
   则所有层执行 `pow(rgb, 1/gamma)`，不再调用 `czm_gammaCorrect`。
   否则所有层使用 `czm_gammaCorrect`，由当前 HDR 宏与 `czm_gamma` 决定转换。
3. 此后按 brightness、contrast、hue、saturation 顺序计算，再乘 sample/layer alpha
   自底向上混合。没有滤镜后的第二次解码或负通道截断；输出阶段保持原 clamp/gamma。

Planar 使用每 tile 的一个布尔快照/uniform 表达原生批次 `APPLY_GAMMA` 选择，
而非引入滤镜 shader variants。参与条件在 normal render 发布；隐藏、alpha=0、
无 READY 贡献的层不改变该选择。图层 alpha=0 不触发新请求策略或缓存释放。
其余 identity 滤镜继续精确跳过，数学上等价于原生中性参数。

当前 Planar baseColor 合成基底与 Surface 输出是不透明的，因此保留已有 RGB mix；
世界透明度仍由独立 opacity 管理，不借此扩展 Globe 的 cutout/day-night/multipass 能力。
Material、baseColor、矢量与最后一次显示转换不变。没有上游修改或新 SGP。
源码同步只迁移必要分支数学，不复制 Globe 的椭球采样和渲染器。

升级时重新对照上述官方函数的分支范围、排除条件和滤镜顺序。验证以双世界同输入的
实际像素为准，包括非默认 gamma 对同批次其他图层的影响。兼容性选择会改变旧 Planar
非默认滤镜输出；旧截图应按新契约验收，不用曝光补偿。

## 2026-12-16 图层显示快照的共享范围

同一图层在一次正常渲染中只采集一份颜色滤镜、透明度和分屏参数。各瓦片的影像槽引用这份快照，
并分别保存纹理、覆盖和坐标变换。是否使用批次 gamma 仍根据本瓦片的已就绪图层判定。
拾取和深度重放只读最近发布的显示参数。共享范围局限于当前地表的图层运行时，不跨世界或图层共享。
不改变请求、资源所有权和颜色顺序。见[地表命令与影像绑定评审](../../../AgentDocs/planar-terrain-advanced/reviews/2026-12-16-planar-surface-commands.md)。
