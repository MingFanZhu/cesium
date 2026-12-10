# ADR-0217 分页高斯加载与切片

状态为 accepted。公共入口为 `SceneGISGaussianPagedPrimitive`，接收 `entry.json`。SH0 使用 `sg-paged-2`，SH1 至 SH3 使用 `sg-paged-3`。局部米制坐标通过入口的明文 `localToFixed` 或显式 `modelMatrix` 摆位。两者同时存在时，应用矩阵左乘资产矩阵。

`Tools/GaussianSplatTiler/paged/slice.py` 是独立 Python CLI。离线配对、分区与完整层打包只产生入口、根目录、压缩根块、细节记录和残差五份文件。服务器需支持单段与多段 HTTP Range。浏览器和引擎包均不依赖 Python。

图元在主 3D 透视视图的 Gaussian Pass 中绘制。Bootstrap 验证并转移全局根。Coordinator 管理完整层、缓存与槽位，Selection 按当前观察选择层级，Data 读取所需记录，Order 对已注册中心进行稳定排序。主绘制帧发布已接纳的集合；Order 确认后才能复用旧槽位。非活动切片缓存可通过 `maximumCacheBytes` 调整，活动槽位和绘制预算分别受 `maximumResidentSplats` 和 `maximumSelectedSplats` 约束。

五个自有 Worker 随 Cesium 的 Worker 构建发布，排序 WASM 和加载模块位于 `Assets/SceneGIS/GaussianPaged/`，随同一版引擎部署。工具目录的 `wasm/build.sh` 使用 Emscripten 3.1.56 重建这两个资源。复用当前剖切、压平、媒体投射与前向颜色接收路径，分页高斯保留采集色与高度雾。上游接入沿用已有 SGP-0008、SGP-0065 等缝隙，本次没有上游文件变更。
