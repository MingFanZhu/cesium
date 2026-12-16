# 环境目录、命名与状态归属

- 类型 phase，状态 completed，架构与执行自检，2026-12-16。基线 `a9cb1b415e`，分支 `feature/atmosphere-clouds-effects-refactor`。
- [总体计划](2026-08-14-atmosphere-clouds-effects-extension.md)、[资源和合成](2026-12-16-environment-render-targets.md)、
  [光照和程序准备](2026-12-16-environment-lighting-preparation.md)。依据 ADR-0271、0272，无新接口讨论。

## 目标与边界

私有模块分散，Lighting、Resources 等短名不能表达用途。云重建、阴影和泛光的状态仍直接写入主渲染器。
按负责人确认的分组整理 Environment 根目录及 Atmosphere、Clouds、PostProcess。保留公有控制器和
Scene、Model 等上游直接导入的适配器位置。共享 Shader、上游挂接和光学公式不动。

## 执行步骤与验收

1. 核对根导出、深导入、单元测试和包路径断言。更新 LUT 上传验证到实际资源创建处。
2. 采用 CelestialLighting、VolumetricCloudPass、CloudShadowPass、EnvironmentRenderResources、
   EnvironmentBloomPass。按每个渲染器实例持有云历史、云影图集、泛光与异步程序状态；
   GPU 资源保持原来的换代与销毁边界，避免每帧构造状态。
3. 更新私有诊断读取，验证实例隔离、切换、失败回收与真实画面回归。
   核对生成入口与构建、类型、定向严格 WebGL、路径校验和格式检查，评审后独立提交。

## 实施与验证

10 个私有模块迁入 Environment。主渲染器从 1186 行降到 971 行，云重建、云影、泛光、资源准备分别由独立实例负责。
保留共享的场景、相机快照和输入纹理。默认环境和模型等接入适配器保留原路径。
[ADR-0273](../../../Documentation/SceneGIS/Decisions/ADR-0273-environment-pass-ownership.md) 记录职责和升级边界。
已同步私有引用、纹理上传和包校验。补充实例隔离，校正平面光照与云影探针。41 项定向测试通过。
见[评审](../reviews/2026-12-16-environment-ownership.md)。
