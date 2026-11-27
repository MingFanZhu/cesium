# SceneGIS WebGL2 扩展综合审阅计划

- 类型与状态　跨扩展代码审阅计划，七轮已完成。作者角色为架构评审，2026-11-27 创建，2026-11-28 汇总。
- 目标版本　`feature/scenegis-test-layout@e59d9b8a3a`，官方基线为 Cesium 1.144 的 `6d5d8b1f07`。
- 归档位置　[Rendering Quality 总体计划](2026-09-18-rendering-quality-extension.md)。本次交付为审阅记录，后续实现由负责人讨论决定。
- 审阅结果　[综合审阅、分轮证据与待讨论事项](../reviews/2026-11-27-webgl2-audit.md)。后续处置记录见[已完成的修复清单](2026-11-28-webgl2-remediation.md)。
- 范围依据　[上游基线](../../../.scenegis/upstream-base.json)、[SGP 清单](../../../.scenegis/upstream-patches.json)、[SceneGIS 架构](../../../Documentation/SceneGIS/Architecture.md)及 [AgentDocs 扩展目录](../../README.md)。

## 目标与证据

以整个仓库的 SceneGIS 增量为范围，沿正常调用链检查设备能力、输入 sampler、输出附件、CPU 准备、GPU 提交、跨 pass 数据复用、生命周期、WebGL2 用法和模块职责。用户提出的延迟、局部灯、SSR、水面作为首批可复现场景。

按 Git 跟踪文件清点，基线含 31 个扩展协作目录、275 个 engine 自有运行时 JS、180 个自有 GLSL、6 个 SceneGIS Worker 入口和 3 个自有 Widgets 模块。补丁清单含 62 个 active SGP，覆盖 91 个不同上游路径。使用基线差异补查自有目录以外的接缝、资产、工具和验证入口。相邻 Viewer、SDK 作为消费方，审阅对象为本仓库。

每轮记录生产者、消费者、触发条件、风险、证据及下一步。区分本次设备观测、由源码或格式推导的上界、既有测试证据和仍需确认的假设。严重度按用户影响排序。收益评估分别报告 draw、上传量、显存或耗时，各项以实际取得的证据为限。

## 分轮覆盖

| 轮次 | 扩展与横向范围                                                                                                                                                 | 审阅出口                                                                |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1    | `webgl-deferred-renderer`、`rendering-quality`，涵盖 Scene 主视图、材质布局、局部灯、AO、SSR、SSIL、水面、专用透明与拾取                                       | 给出纹理或 MRT 触顶路径、真实设备变体、重复提交与已有复用，对照成熟引擎 |
| 2    | `atmosphere-clouds-effects`、`planar-environment`，涵盖 Globe/Planar 天空、云雾、阴影、环境反射、天气、TAA、曝光与最终合成                                     | 追踪按需更新、历史与全屏目标，区分冷启动、静止帧和动态帧                |
| 3    | `planar-world`、`planar-terrain`、`planar-terrain-advanced`、`planar-surface-styling`、`planar-materials`、`globe-terrain-clipping`                            | 追踪瓦片选择、影像、裁剪、地形 Worker、缓存及与主通道的交接             |
| 4    | `vector-tiles`、`planar-content`、`planar-batching`、`planar-clustering`、`planar-geojson`、`planar-czml`、`planar-api-integration`、`planar-viewer-bootstrap` | 检查数据到绘制的路径、批处理与实例、增量缓冲、拾取及移除/销毁           |
| 5    | `s3m`、`gaussian-splats`、`model-instancing`、`model-flatten`、`model-clipping`、`viewshed`、`video-projection`，涵盖 Model、3D Tiles、点云及离线来源          | 核对上传与排序、异步生命周期、观察者/投影附加通道、渲染边界             |
| 6    | `gpu-particles`、`fluid-simulation`、`urban-wind`、`mesh-voxelization`                                                                                         | 追踪模拟步进、ping-pong、体纹理、GPU/CPU 同步与可见性条件               |
| 7    | `engine-distribution`、`test-infrastructure`，涵盖公共入口、Renderer 依赖方向、WebGL2 接缝、构建/发行/测试                                                     | 对照正式契约、SGP 与实际载入路径，汇总模块边界、验证盲区和优先级        |

轮次是审阅顺序。多个扩展共用的路径只跟踪一次，并在其他轮次引用。已关闭的视觉验收按各扩展记录保留。出口以覆盖表有源码入口、检查结果和已知限制为准，单机结果须注明设备。发现留在原扩展体系的审阅文档，待汇总后由负责人选择优化范围及可接受的画质取舍。

## 上游接缝索引

下表按主要职责归入一轮。编号均使用 `SGP-` 前缀，连续区间包含两端。与清单逐项核对，62 个 active 登记全部有归属。同一文件可以参与多轮。具体路径、关联 ADR 和既有测试保留在[补丁清单](../../../.scenegis/upstream-patches.json)。

| 轮次 | 登记编号                                                                   | 重点接缝                                               |
| ---- | -------------------------------------------------------------------------- | ------------------------------------------------------ |
| 1    | 0014、0016、0017、0019、0026、0045–0049、0051–0053、0055–0059              | 延迟材质与分层附件、Globe、点云/EDL、透明水体和局部光  |
| 2    | 0003、0008–0010、0013、0015、0018、0020、0022–0025、0027、0028、0044、0060 | 天空与环境、阴影、曝光、时间累积、显示变换             |
| 3    | 0001、0004、0007、0043、0070                                               | World/Camera、地形就绪和 Globe 裁剪                    |
| 4    | 0002、0005、0006、0011、0012、0050、0062、0063、0066                       | Viewer、图层、原生数据源及聚类                         |
| 5    | 0054、0064、0065、0067、0068、0075                                         | 高斯资源、模型裁剪与包围体、观察者                     |
| 6    | 0072                                                                       | 区域几何加载及静态三角形快照                           |
| 7    | 0021、0061、0069、0071、0073、0074、0076                                   | uniform 数组更新、Worker、着色器准备、卷帘、发行与测试 |
