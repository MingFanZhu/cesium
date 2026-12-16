# ADR-0273 环境渲染目录与实例状态

- 状态 accepted，2026-12-16，Cesium 1.144。
- [阶段计划](../../../AgentDocs/atmosphere-clouds-effects/plans/2026-12-16-environment-ownership.md)。细化 [ADR-0271](ADR-0271-environment-screen-passes.md)
  和 [ADR-0272](ADR-0272-environment-lighting-preparation.md)。无上游改动。

## 背景

先前拆出私有模块后，渲染器仍保存全部阶段的临时变量和历史。移动字段时，统一的 uniform 表
容易读到错误的实例。场景中还存在模型光照、延迟光照和间接光照，单用 Lighting 无法标明来源。

## 决定

- 公共控制器保留在 SceneGIS/Scene。引擎直接引用的默认环境、模型光照及平面地表适配器仍在原处。
  私有渲染实现位于 `SceneGIS/Scene/_private/Environment/`，分为 Atmosphere、Clouds、PostProcess 和共享调度。
  遵循现有私有导出约定。文件移动同步维护深导入、Specs、资源和包路径断言。
- 每个渲染器持有独立的 SceneGISVolumetricCloudPass、SceneGISCloudShadowPass、
  SceneGISEnvironmentBloomPass 和 SceneGISEnvironmentRenderResources。各绘制阶段在初始化时
  创建自己的 uniform 绑定。云历史、级联、临时向量和泛光目标按实例管理。
  场景、观察者快照、输入颜色与深度由渲染器共享，执行时借用。
- 资源管理器拥有已发布资源和未发布程序。大气与云使用同一代顶点数组、纹理、命令和帧缓冲。
  整代换代时先构建候选，再交换、重绑云影与泛光，最后释放旧组。
  云影和泛光各自拥有独立图集或目标，释放时不得销毁借用的顶点数组。
- SceneGISCelestialLighting 负责天体、观察者和主光照计算。云影阶段填写接收方所需的图集信息，
  光照模块随后冻结并发布本帧记录。球面与平面保留各自的参考系。

## 验收边界

以多实例 uniform 隔离、异步取消、资源换代、双世界严格 WebGL 像素、历史重建与销毁验证职责。
路径变更需检查生成入口、binary16 上传位置和 engine 包内容。见[评审](../../../AgentDocs/atmosphere-clouds-effects/reviews/2026-12-16-environment-ownership.md)。
