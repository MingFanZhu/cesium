# SceneGIS WebGL2 扩展综合审阅

2026-11-28 分轮修复已完成。以下记录保留审阅时的实现与实测数据，11 项修复和两项条件性候选见[问题清单与实机复核](../plans/2026-11-28-webgl2-remediation.md)。

- 类型与状态　跨扩展代码审阅。七轮排查已完成，发现项保持 open，待项目负责人讨论。
- 作者与日期　架构评审，2026-11-27 创建，2026-11-28 汇总。审阅目标为 `feature/scenegis-test-layout@e59d9b8a3a` 的 SceneGIS 增量。
- 范围与依据　[审阅计划及 31 个扩展清单](../plans/2026-11-27-webgl2-audit.md)、[原生不透明延迟契约](../../../Documentation/SceneGIS/Decisions/ADR-0161-unified-opaque-deferred-direction.md)、[共享深度](../../../Documentation/SceneGIS/Decisions/ADR-0158-shared-deferred-depth.md)、[分块光照](../../../Documentation/SceneGIS/Decisions/ADR-0157-tiled-local-lighting.md)、[上游补丁清单](../../../.scenegis/upstream-patches.json)。
- 交付范围　仓库内的审阅文档。改动的 upstream-owned files 为 0，对应 SGP 为无。下文的处置建议尚未进入实现。

## 结论

纹理单元不足时的行为取决于绘制路径。Globe 能把多层影像分批，延迟材质能拆出部分扩展附件，另一些布局会在开始绘制前明确拒绝。Planar 半透明受光地形漏算了局部灯占用的一个片元 sampler，已有输入能绕过预检，直接触发程序链接失败。这是本次优先级最高的问题。

资源方面，屏外水面、无清漆材质的 SSR、静止场景的局部光照与矢量瓦片，以及已关闭的流体飞沫，均有可复现的额外工作。也验证了现有复用的效果：普通水面能借用 SSR 的辐射颜色和延迟深度，被拆出的材质绘制只覆盖有相应扩展的几何。优化时须保留已经生效的纹理共享，并按哪些几何参与该通道核算补绘成本。

## 纹理与附件预算

| 路径                   | 实际预算与触顶行为                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 驱动和 Cesium program  | 分别检查顶点、片元和跨阶段总预算。WebGL2 的最低值依次为 16、16、32，最低同时绘制缓冲及颜色附件均为 4。浮点颜色附件还需相应格式可渲染。不同 draw 的 sampler 独立计数，数组按活跃元素计算。Cesium 在链接成功后枚举活跃 uniform 并分配单元，链接失败会抛出。 [Khronos WebGL2](https://registry.khronos.org/webgl/specs/2.0.0/)、[OpenGL ES 3.0.6 §2.12、表 6.31–6.33](https://registry.khronos.org/OpenGL/specs/es/3.0/es_spec_3.0.pdf)、[ShaderProgram](../../../packages/engine/Source/Renderer/ShaderProgram.js#L264)                                                                                                   |
| Globe 地表影像         | 根据实际功能为 Fabric、矢量覆盖等保留单元，透明路径另计受光输入，剩余额度用于本次瓦片的影像。影像太多可分批提交，预留已耗尽且仍需影像时会明确报错。 [预留计算](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISGlobeMaterial.js#L26)、[瓦片批处理](../../../packages/engine/Source/Scene/GlobeSurfaceTileProvider.js#L2936)                                                                                                                                                                                                                                                                            |
| Planar 地表影像        | 按显示图层、Fabric、环境、AO、阴影、裁剪预算超限时报错。透明局部灯变体会漏过此检查，见 P1。按路径核算很重要，普通不透明延迟材质阶段与透明受光阶段的输入不同。 [地表预算](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISPlanarSurface.js#L805)                                                                                                                                                                                                                                                                                                                                                        |
| 延迟材质和共享光照输出 | 基础 G-buffer 至少 4 个浮点附件。选中特征样式可要求 5 个，分类、海洋、多视锥也可增加输出。可拆的材质扩展走深度 EQUAL 补绘。共享光照的反射附件为普通 4 个或清漆 7 个，AO 再加 1 个、SSIL 再加 2 个。超过容量时会尝试拆成两个各自可容纳的组，无法容纳时该布局被拒绝。附件预算独立于 sampler 预算。 [基础及条件附件](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISDeferredLayout.js#L145)、[扩展布局](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISDeferredLighting.js#L1399)、[共享输出拆分](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLightingMrt.js#L92) |
| 已链接现场样本         | 不透明扩展材质场景中，观察到普通模型光照 program 活跃 sampler 为 8，启用分类和点灯后为 10，增加视锥调试后为 11。调试场景中最高观测值为 13。无清漆的 SSR 跟踪、时域、重建三个全屏程序分别为 10、9、6。数字按实际链接程序分别统计，不能累加成一帧的纹理单元数。 [材质验收场景](../../../Specs/e2e/SceneGIS/fixtures/Rendering/延迟扩展材质验收.html)、[SSR 跟踪输入](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISReflectionTracing.js#L83)                                                                                                                                                           |

另外做了一组四附件限额实验。在实际 8/8 的 GPU 上让引擎看到 4 个 draw buffers、4 个 color attachments。单瓦片 Planar、无清漆、同时启用 SSR、AO、SSIL 时，基础材质绘制 1 次，`split=true`，SSR 和 SSIL 均 ready，捕获的 `drawBuffers` 同时启用最多 4 个输出，GL 错误为 0。对已加载的含清漆扩展材质场景施加相同限额，绘制前抛出 `Deferred lighting requires a supported opaque lighting layout.`。现有诊断没有指明缺少几个附件，该信息适合与 sampler 占用一起提供。 [拆分与拒绝条件](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLightingMrt.js#L92)、[抛出位置](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISDeferredLighting.js#L1391)。

在有三组风浪和泡沫的 Planar 可见水面，实测链接程序有 13 个不同的活跃 sampler，包括三张位移、三张法线、三张光照相关纹理、颜色、深度、泡沫和天空。该数是整个 program 的 uniform 数。顶点与片元可能共同使用位移纹理，同一单元被两个阶段采样时会分别计入合并上限。逐一检查 180 个自有 GLSL 的声明只能帮助找到高占用候选，实际预算还受 shader 拼装、变体和链接裁剪影响。 [顶点位移](../../../packages/engine/Source/Shaders/SceneGIS/Water/SceneGISWaterVS.glsl#L63)、[片元波场输入](../../../packages/engine/Source/Shaders/SceneGIS/Water/SceneGISWaterWaves.glsl#L35)、[Khronos ES 3.0.6 §2.12.9.4](https://registry.khronos.org/OpenGL/specs/es/3.0/es_spec_3.0.pdf)。

Filament 按材质模型、功能级和变体公开材质作者可用的份额。Feature Level 1/2 的 lit 材质默认可用 9 个 sampler，启用屏幕空间反射或折射后为 8。Babylon.js 8 的 StandardMaterial 则显式列出可移除的特性与顺序，Effect 在编译失败且有后备变体时重新编译。建议 SceneGIS 先对实际变体预留输入并报告占用明细，对能够保持画面的拆绘继续自动处理。是否允许自动关闭某种效果，应由产品明确支持档位和顺序。 [Filament 材质预算](https://google.github.io/filament/main/materials.html#samplerusageinmaterials)、[Babylon.js 特性次序](https://github.com/BabylonJS/Babylon.js/blob/8.0.0/packages/dev/core/src/Materials/standardMaterial.ts#L1256-L1287)、[Babylon.js 重试条件](https://github.com/BabylonJS/Babylon.js/blob/8.0.0/packages/dev/core/src/Materials/effect.ts#L930-L941)。

## 发现与处置

### P1　Planar 半透明受光地形可以在合法设备上链接失败

**复现。** 使用一个 LOCAL 瓦片、`maximumLevel=0`、`enableLighting=true`、`opacity=0.65`，关闭环境特效、AO 和阴影，加载 16 个各 1×1 像素的常驻影像层。在片元上限为 16 的设备上，无灯时绘制成功。加入一盏照向瓦片的点灯后，ANGLE 报 `FRAGMENT shader texture image units count exceeds MAX_TEXTURE_IMAGE_UNITS(16)`。隐藏一个影像层后恢复绘制。无需大型数据。

**根因与跟进。** 地形预检已计入其他受光输入，遗漏局部灯接收变体使用的参数表。灯光准备阶段已公布 `_sceneGISLocalLightTextureCount`，需要按真实接收条件计入。建议由地形与光照维护者先决定透明影像能否等价分批。分批需要验证透明叠加顺序及逐像素光照次数。最小验收为同一设备的满额无灯、满额有灯、少一层有灯三组，能等价处理或提前给出包含各项占用和上限的诊断。 [预检](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISPlanarSurface.js#L825)、[灯表与接收命令](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLocalLights.js#L123)、[透明地形片元](../../../packages/engine/Source/Shaders/SceneGIS/PlanarSurface/SceneGISPlanarSurfaceFS.glsl#L169)。

### P2　水面全部在屏外时仍复制全屏颜色并推进风浪

**复现。** Planar 普通水面，三组 128 分辨率 FFT，每次采样推进 0.1 秒。相机在 `(1000,-20,15)` 垂直向下，保留可见地形，水面无可见命令，相机在水体外，SSR 关闭。该帧实际提交 1 次水面颜色拷贝、3 次频谱演化、42 次蝶形变换、3 次结束处理，以及 6 次波场 mipmap 生成。将水面设为 `show=false` 后，这些提交均为 0。 [水面场景](../../../Specs/e2e/SceneGIS/fixtures/Planar/局部水面.html)、[风浪更新](../../../packages/engine/Source/SceneGIS/Scene/SceneGISWaterSurface.js#L783)、[瓦片剔除](../../../packages/engine/Source/SceneGIS/Scene/SceneGISWaterSurface.js#L454)。

**GPU 时间。** 同一视角热身后，使用 `EXT_disjoint_timer_query_webgl2` 分别包住风浪更新和颜色拷贝，得到 25 帧有效样本，disjoint 为 false。风浪更新中位 0.258 ms，四分位区间 0.250–0.275 ms。全屏颜色拷贝中位 0.011 ms，四分位区间 0.010–0.011 ms。两个数是这台设备在 800×600 下的局部 GPU 时间。

**根因与跟进。** 水面先登记、再剔除瓦片。颜色生产者看登记数量，消费者已检查实际可见命令。建议水体与延迟管线维护者先让无消费者的快照跳过，验收可见水面、潜水和要求保留背景的悬空流体。48 次模拟 draw 的处理需要另行验证共享风场、泡沫历史、重新入镜时的相位连续性。 [登记](../../../packages/engine/Source/SceneGIS/Scene/SceneGISWaterSurface.js#L870)、[颜色生产](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISDeferredLighting.js#L2113)、[颜色消费](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISWaterFrame.js#L184)。

### P2　没有清漆材质时 SSR 仍持有并采样清漆通道

**证据。** 主布局已识别 `coat=false`，后续仍为全分辨率的清漆射线和结果各保留一个 RGBA16F 附件，跟踪结果和两份时域历史也各保留一个。链接后的跟踪、时域、重建程序仍有清漆 sampler。以时域启用、跟踪倍率 0.5、偶数宽高计算，这部分附件合计每显示像素 22 字节，800×600 约 10.1 MiB，1920×1080 约 43.5 MiB。这里计的是可独立辨识的附件容量。实际驱动显存、带宽和 GPU 耗时需要另测。 [主布局的清漆检测](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLightingMrt.js#L87)、[全分辨率分配](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISScreenSpaceReflections.js#L41)、[跟踪与历史格式](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISReflectionTracing.js#L25)、[两份历史](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISReflectionTracing.js#L172)。

**跟进。** 反射维护者可评估无清漆的附件和 shader 变体。验收场景需覆盖清漆模型中途进入或离开视野、分辨率变化及历史首次重建。六级 Hi-Z 当前各占一个采样器。若另行试验 mip 链，需要保持自定义最小深度归约、奇数尺寸边缘及读写反馈约束。 [层级构造](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISReflectionTracing.js#L164)、[SSR 契约](../../../Documentation/SceneGIS/Decisions/ADR-0097-hierarchical-screen-space-reflections.md)。

### P2　相机与唯一点灯静止时仍重建分块并上传 28 KiB

**证据。** 在 800×600 的已加载场景中固定灯光与相机，再请求渲染一帧。针对灯表捕获到三次 `texSubImage2D`，尺寸依次为 256×4、256×2、256×1。RGBA32UI 每个 texel 占 16 字节，合计 28 KiB。CPU 仍遍历受影响格子统计和填表。LTC 已按需缓存。单张整数纹理合装灯参数、表头和索引也已经节省 sampler。 [入口](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLocalLights.js#L44)、[CPU 分块](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLightTiles.js#L126)、[上传范围](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLightTiles.js#L197)。

**跟进。** 局部光照维护者可先比较上次打包内容，只上传活跃行或变化区间，再决定是否缓存格表。灯可原地修改，相机姿态、投影、视口、矩形灯占用和观察者视图切换都会改变数据。验收应覆盖静帧零重复上传与变化帧正确更新。28 KiB 对应上述场景的每个实际渲染帧。

### P2　稳定矢量瓦片在同一帧计算三次相同覆盖

**证据。** Planar 城市场景加载完成后固定视图并渲染一帧。一个数据源、一个可见瓦片、七条图层绘制命令，`selectRender` 的三次覆盖选择得到相同的目标瓦片、已发布驻留集合及几何覆盖结果。其底层为每个目标搜索可用父子覆盖。三次调用分别位于保护驻留、驱逐后及资源准备后。 [城市场景](../../../Specs/e2e/SceneGIS/fixtures/vector-tiles/planar-city.html)、[三个调用点](../../../packages/engine/Source/SceneGIS/Scene/SceneGISVectorTileLayer.js#L710)、[覆盖算法](../../../packages/engine/Source/SceneGIS/Core/_private/_SceneGISVectorTileRenderCover.js#L19)。

**跟进。** 矢量瓦片维护者可在同帧目标和驻留发布集合都未变化时复用结果。保留驱逐或 Worker 新结果发布后的重算，并验证父子切换和缓存压力下的连续覆盖。本次观测定位到 CPU 选择，未发现对应的三倍 GPU 绘制。

### P2　流体飞沫关停并超过最长寿命后仍逐子步绘制

**证据。** 飞沫强度从正值调至 0 后停止生成并隐藏，已存在的飞沫按固定模拟步继续老化。Shader 出生寿命上限 0.9 秒，槽位耗尽后求解器仍以“已分配过飞沫池”为条件运行。16 槽、1/30 秒固定步、无新主粒子的实机场景，在关停后的第 28 和第 35 步（0.933、1.167 模拟秒）仍各执行一次飞沫模拟 draw，飞沫显示命令为 0。 [步进条件](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISFluidSolver.js#L326)、[显示条件](../../../packages/engine/Source/SceneGIS/Scene/SceneGISFluidPrimitive.js#L573)、[寿命](../../../packages/engine/Source/Shaders/SceneGIS/Fluid/SceneGISFluidSpray.glsl#L89)、[原有老化约定](../../fluid-simulation/plans/2026-10-23-fluid-spray.md)。

**跟进。** 流体维护者可按实际推进的模拟时间界定排空期，保留排空期间的老化与复开时的确定性随机序列。暂停、reset、关停后立即再开需走现有语义。无需同步读取 GPU 粒子数。

### P3　渲染布局、环境帧准备和模块依赖有明确整理边界

- **延迟与屏幕效果。** `DeferredLighting` 约 2160 行，兼有布局验证、光照组构造、派生命令、附件生命周期和水面颜色发布。启用 SSR 与 SSIL 时，延迟入口、SSIL 和 SSR 的 MRT 入口均可扫描视锥中的不透明命令做布局判断。建议渲染架构维护者先收敛同一视图的命令事实与各 pass 的需求，再把目标分配和执行分离。各入口的资格谓词和绑定 framebuffer 需要保留。 [延迟入口](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISDeferredLighting.js#L1385)、[SSIL 入口](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISScreenSpaceIndirectLighting.js#L96)、[SSR 入口](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISScreenSpaceReflections.js#L99)、[MRT 默认布局计算](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISLightingMrt.js#L419)。
- **环境更新。** Globe、关云、开空中透视，固定相机和时间，连续两个实际渲染帧各调用三次参考坐标发布，天空反射 generation 均保持 1。光照准备、背景和 HDR 入口分别调用 `updateFrame`。环境维护者可复用相同时间和 World 的天文、参考系数据，仍应按实际视图更新投影与抖动。这里观测到的是 CPU 调用次数。 [帧准备](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISEnvironmentEffectsRenderer.js#L1977)、[天空更新条件](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISSkyReflections.js#L148)。
- **层级与循环引用。** 对 engine 自有 JS、6 个专用 Worker 和 Widgets 自有模块共 284 个 JS 解析静态 import/export，共 2418 条引用。四个 Core 几何类型 Box、Cylinder、Ellipsoid、Polyline 仅为选取顶点格式而直接引用原生 Scene 的 Appearance。可核对现有格式常量后使用 Core 的 `VertexFormat`。自有模块子图还出现一组双向引用：World 调用 Camera 的射线/平面数学，Camera 又用 World 类型判断。建议 Planar 维护者将无 World 依赖的数学运算下沉，保留现有类型判断契约。当前未观测到初始化错误。 [Core 几何入口](../../../packages/engine/Source/SceneGIS/Core/SceneGISPlanarBoxGeometry.js#L5)、[Polyline](../../../packages/engine/Source/SceneGIS/Core/SceneGISPlanarPolylineGeometry.js#L6)、[World 调用](../../../packages/engine/Source/SceneGIS/Scene/SceneGISPlanarWorld.js#L813)、[Camera 回引](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISPlanarCamera.js#L63)。

## 七轮覆盖记录

下表与计划中的扩展目录逐轮对应，记录主路径检查的出口。每个公开类、着色器排列和设备组合的逐项认证仍需各自的测试环境。

### 第1轮　主视图与材质

Scene 按视锥处理不透明 G-buffer 与灯组。材质数组用 RGBA16F `TEXTURE_2D_ARRAY`、`texStorage3D` 和分层 framebuffer view，将多个材质层变成一个输入 sampler。AO、SSR、SSIL 使用延迟线性深度。扩展材质场景稳定后，基础几何 8 次、额外材质 0 次。开启分类和点灯后基础仍为 8 次，额外材质 6 次。两种情况下灯光提交均为 14 次，SSR 几何重捕获均为 0。在普通水面场景开启 SSR 后，同一帧比对纹理对象确认水面借用 SSR 的辐射颜色与延迟深度，颜色链只生成一次 mipmap。水面反射射线由水面法线决定。 [材质数组](../../../packages/engine/Source/SceneGIS/Renderer/_SceneGISMaterialArray.js#L18)、[水面借用](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISWaterFrame.js#L218)、[既有按绑定合并灯组评审](../../webgl-deferred-renderer/reviews/2026-11-26-lighting-binding-equivalence.md)

### 第2轮　大气、天气、阴影、后处理

核对天空 cubemap 的失效条件、低分辨率云与历史、级联阴影、AO/SSIL、TAA 深度和曝光历史。天空 cubemap 在参考系、位置或夜间环境达到变化阈值时重捕获。曝光用有界的 GPU 直方图输入与小尺寸适应目标。TAA 的最终深度考虑后续可见物体，影像质量依赖各阶段的深度时点。环境重复准备见 P3。 [天空捕获](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISSkyReflections.js#L185)、[云通道](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISEnvironmentEffectsRenderer.js#L3362)、[曝光](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISAutoExposure.js#L110)、[级联阴影](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISCascadedShadows.js)

### 第3轮　World、地形、影像、裁剪

追踪 Planar 选择目标瓦片、保持可渲染祖先、驱逐、影像和地形资源释放、Worker 任务到主线程上传，以及双 World 在材质/裁剪接缝的分歧。透明 Planar 是预算失败入口。四叉树驱逐会在确定实际移除数之前排序候选，可在瓦片规模足够大时单独计时。 [渲染瓦片](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISPlanarQuadtree.js#L334)、[驱逐](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISPlanarQuadtree.js#L379)、[影像生命周期](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISPlanarImagery.js#L248)、[地形调度](../../../packages/engine/Source/SceneGIS/Core/_private/_SceneGISPlanarTerrainWorkerScheduler.js)

### 第4轮　矢量、DataSources、批处理、Widgets

追踪 GeoJSON/CZML → Planar Visualizer → 几何/符号/聚类 → draw 与 pick，及 Viewer 对 World 的接入。已用批处理、按容量选索引宽度、增量上传符号 buffer，图层覆盖仍有独立 CPU 开销。发布、驱逐、拾取和移除对象的时点影响可复用范围。 [Visualizer 路由](../../../packages/engine/Source/SceneGIS/DataSources/_private/_SceneGISPlanarVisualizersCallback.js#L66)、[地面批次](../../../packages/engine/Source/SceneGIS/Scene/SceneGISPlanarGroundPrimitive.js#L334)、[符号更新](../../../packages/engine/Source/SceneGIS/Renderer/_private/_SceneGISVectorSymbolResources.js#L90)、[Widgets 自有模块](../../../packages/widgets/Source/SceneGIS/)

### 第5轮　模型、大规模点数据与观察者

S3M 通过有界缓存、异步任务与原生 Model 进入绘制。分段高斯用不可变整数数组纹理、按层上传、Worker 排序和代次校验。既有高斯覆盖选择和页所有权测试本次运行 32 项通过。核对实例包围、裁剪/压平和点渲染的独立语义。可视域 blocks 样例稳定后，两个主渲染帧各自执行 6 次观察者深度 draw。观察者使用自己的视点和对象集合，复用需证明二者及几何版本均相同。视频上传已有视频帧回调和解绑取消。 [S3M 更新](../../../packages/engine/Source/SceneGIS/Scene/SceneGISS3MLayer.js#L690)、[高斯纹理](../../../packages/engine/Source/SceneGIS/Renderer/_SceneGISGaussianTextureArray.js#L35)、[观察者捕获](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISObserverPasses.js#L372)、[视频帧管理](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISVideoTexture.js#L109)、[可视域样例](../../../Specs/e2e/SceneGIS/fixtures/可视域分析.html)

### 第6轮　粒子、流体、风场、体素

粒子与风场使用 GPU ping-pong、MRT 和有界步进。风场取样 API 单独通过 PBO、fence 异步取回小区域。流体每子步的 bitonic 邻域排序在容量为 2 的 m 次方时需 m(m+1)/2 次 compare-exchange 绘制，另有建键和格表步骤。表面形状已有 dirty 控制，飞沫排空见 P2。体素化按瓦片分帧快照并限制输入字节和三角数。同一 primitive 的不同实例共享原始读取结果，Worker 提交前却按 mesh 逐一复制位置和索引。高实例数场景可测输入峰值，若按唯一几何复制，必须保留调用者数组所有权及各实例变换。 [粒子入口](../../../packages/engine/Source/SceneGIS/Scene/SceneGISGpuParticleSystem.js#L489)、[风场查询](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISWindQuery.js#L46)、[流体建表](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISFluidSolver.js#L283)、[模型实例快照](../../../packages/engine/Source/SceneGIS/Scene/_private/_SceneGISReadModelTriangles.js#L53)、[逐 mesh 复制](../../../packages/engine/Source/SceneGIS/Core/SceneGISVoxelizer.js#L252)

### 第7轮　层级、集成、发行与验证

核对官方基线、SGP 清单、Scene/Renderer/Framebuffer 接缝、生成边界、独立发行入口与版本化测试夹具。模块依赖检查见 P3。浏览器证据走本地现有 CesiumUnminified 单入口。独立发行通过 gulp 任务生成 ESM、类型及运行时资源。本次没有重建或测量发行包。 [分层约束](../../../Documentation/SceneGIS/Architecture.md)、[分层附件接缝](../../../packages/engine/Source/Renderer/Framebuffer.js#L16)、[构建入口](../../../gulpfile.js#L29)、[发行组装](../../../scripts/scenegis/build-distribution.mjs)、[浏览器测试入口](../../../Specs/e2e/playwright.config.js)

## 验证边界与讨论顺序

还核对了容易被重复实现的两处 Renderer 接缝。原生浮点 uniform 数组已有按打包值跳过相同上传的路径，ShaderProgram 支持在 `KHR_parallel_shader_compile` 可用时轮询已提交程序的完成状态。这项可选扩展解决准备阶段的阻塞。可链接的材质组合仍取决于设备预算。 [uniform 数组更新](../../../packages/engine/Source/Renderer/createUniformArray.js#L174)、[异步编译完成查询](../../../packages/engine/Source/Renderer/ShaderProgram.js#L576)。

浏览器为 Windows 上的 Chrome 158，ANGLE D3D11，物理 GPU 为 NVIDIA GeForce RTX 3060 Ti。实测顶点/片元/合并纹理单元为 16/16/32，draw buffers/color attachments 为 8/8。纹理溢出和极小流体样本使用 320×240。材质、水、矢量、天空及观察者样本使用 800×600。通过已绘制 program 的活跃 uniform、实际 GL 调用、引擎指定通道的计数或纹理对象身份取证。时间固定和推进的场景分别注明，报告中没有把对象登记数或 shader 源码声明数换算成 draw。

判断结果能否复用，要核对相机、对象集合、深度生成时点和消费者所需的背景。普通水面、悬空流体和透明物体在这几项上有实际差异。当前缺少移动端或只有 4 个 MRT 的物理设备数据、跨 GPU 帧时和驱动显存峰值。4 MRT 的两种行为由源码及桌面 GPU 上的受控限额实验验证。选定优化后可在目标设备上用相同场景复核画面、资源和帧时。

覆盖核对结果为 31/31 个扩展、62/62 个 active SGP。上游补丁审计通过，核对到 91 个已登记上游路径，本次交付涉及上游路径和生成文件均为 0。高斯分段覆盖与页所有权两个现有 Node 测试文件运行 32 项通过。全量 AgentDocs Markdownlint 通过，全量 Prettier 报出 697 个本次改动以外的既有文件。 [分轮接缝索引](../plans/2026-11-27-webgl2-audit.md#上游接缝索引)、[补丁审计](../../../scripts/scenegis/audit-upstream-patches.mjs)、[高斯覆盖测试](../../../Tools/GaussianSplatTiler/test/runtime/segmentedActiveCut.test.js)、[页所有权测试](../../../Tools/GaussianSplatTiler/test/runtime/segmentedAssetPageOwnership.test.js)。

建议负责人先确定纹理超限时要求等价分批、预检拒绝和允许牺牲画质各自适用的产品条件。随后可独立讨论三个验收边界清楚的变更：水面无人消费的颜色复制、无清漆 SSR 资源布局、空飞沫池的步进。灯光上传与矢量覆盖适合在持续渲染的大场景上再按 CPU/GPU 帧时排序。本段为首次审阅时的讨论建议。最新处置见[修复清单](../plans/2026-11-28-webgl2-remediation.md)。
