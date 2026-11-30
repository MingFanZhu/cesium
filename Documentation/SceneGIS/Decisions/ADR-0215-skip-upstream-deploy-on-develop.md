# ADR-0215 SceneGIS 开发分支跳过上游部署

- 状态 active
- 日期 2026-11-30
- 上游补丁 SGP-0077

继承的 `deploy` workflow 会在 `scenegis/develop` 推送时运行 Cesium 的发行 ZIP、
npm 包验证和 S3 部署流程。[失败记录](https://github.com/MingFanZhu/cesium/actions/runs/46346184858)
显示构建和打包成功，Node 冒烟测试请求世界地形时失败。本地复跑得到 Cesium ion HTTP 401。
日志中的 S3 部署凭据为空。

将 `scenegis/develop` 加入 `deploy` 的 `push.branches-ignore`。该分支使用本地构建和验证，
其他分支继续匹配原有触发规则。此变更限定在上游 workflow 的分支过滤器。
同步 Cesium 时检查过滤器是否仍有效。若上游 workflow 已排除该分支，可以移除补丁。
