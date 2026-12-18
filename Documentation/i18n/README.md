# API 文档翻译维护

本目录保存 Cesium 原生 JSDoc 的外部翻译数据及文档 UI 文案，独立于引擎源码与发行品牌。工具位于
[scripts/docs-i18n](../../scripts/docs-i18n/)，所有生成结果位于 Build。
不修改上游注释，不从压缩 bundle 或生成 HTML 反推 API，不调用在线翻译服务。
SceneGIS 自有公开 API 的自然语言直接维护在源码中文 JSDoc 中，不进入外部翻译词条、
原文清单、缺失统计或待复核报告。新增或修改自有 API 时直接更新其 JSDoc。

## 构建与产物

`npx gulp buildSceneGISDocs` 或完整的 `npx gulp buildSceneGIS` 生成单一中文文档：

- `Build/SceneGIS/Documentation/`：完整 HTML、api-doclets.json、api-index.json。
- 同目录 `translation-source.json`：品牌映射前的 Cesium 原生英文翻译单元。
- 同目录 `translation-report.json`：原生翻译的覆盖数量、missing/stale 单元和 unused 词条。

不再生成重复英文树、语言目录发现或切换按钮。搜索仅匹配侧栏列出的 API 名称，
不搜索说明或成员方法。完整 API 索引仍保留给 SDK。
原 Cesium `buildDocs` 的配置、扫描和模板路径保持不变；中文发行由新增文档目标组合生成。

API 页面不展示翻译流程、源码语言维护说明或生成工具页脚。原生翻译报告入口仅放在
文档首页的“文档资源”列表中，使用相对链接 `translation-report.json`，适用于根目录和
多级子目录部署。本 README 记录翻译、原文变更复核和 SDK 元数据消费规则。
页面继续由当前源码的 JSDoc 生成，只在 SceneGIS 构建复制出的模板中调整展示。

产品行为限制与原文翻译分开维护。scripts/scenegis/documentation-notices.cjs 按稳定符号 ID
为相关原生 API 追加“SceneGIS 渲染限制”，用于说明延迟渲染下已被替代的环境视觉路径。
它在翻译和报告生成之后、品牌映射和 HTML / SDK 元数据生成之前执行，不进入翻译词条、
原文摘要或覆盖统计，也不改变原 Cesium 文档生成目标。SceneGIS 自有 API 仍直接写中文 JSDoc。

## 词条格式

每个 `zh-CN/api/*.json` 是同一语言的一个维护分组，不要求与源码模块一一对应。
目前分组包括通用词条、场景/相机、影像/3D Tiles、图元/实体、向量/矩阵/空间求交，
以及资源请求、日期/时钟/区间、地图投影、影像和地形提供者，以及模型、标注、材质、裁剪、后处理、光照、粒子等渲染说明，以及实体图形、属性、数据源、可视化器和几何更新器，以及几何构造、空间运算、样条、插值和数值类型，以及界面控件、视图模型、输入事件和相机控制器，以及集合、错误、URI、Worker 和渲染常量，以及结构化元数据、地理编码、服务提供者和瓦片可用性，以及体素、I3S、全景、缓冲图元和其余专用场景能力。
ion 元素查询、变更检测和几何捕捉接口及其通用服务契约维护在 `ion-services.json`。
已完成的 637 个根符号的字段覆盖由 `scripts/scenegis/documentation-translations.test.mjs` 检查；
上游为这些类增加或更改说明后，需要同步补齐词条。当前源码对应的原生字段已全部覆盖；新增缺口、原文变化仍以每次构建报告为准。

```json
{
  "schemaVersion": 1,
  "locale": "zh-CN",
  "entries": [
    {
      "id": "Scene#pick",
      "field": "params/windowPosition/description",
      "sourceHash": "sha256:<64 lowercase hexadecimal characters>",
      "text": "窗口坐标，原点位于左上角。"
    }
  ]
}
```

`id` 是原始 JSDoc longname，不包含发行品牌前缀。字段选择器包括 description、classdesc、
summary、deprecated；params/参数名/description、properties/属性名/description；
returns/序号/description、exceptions/序号/description、yields/序号/description；
performance/序号、experimental/序号、see/序号、demo/序号及 examples/序号/caption。
see/demo 只提取说明和显式链接显示文字；纯符号、URL、无显示文字引用及代码保持原样。
参数名和属性名保留完整点号名称；选择器内部的 `~`、`/` 分别转义为 `~0`、`~1`。

原文摘要仅规范化 CRLF，再计算 SHA-256。相同 longname 和字段的重载通过原文摘要区分。
原文已变时不使用旧译文；报告列出 stale 和 source-changed。已删除字段列为 field-removed。
重复词条、非法格式或破坏 HTML/链接/代码的翻译使文档构建失败。

这是一项构建时检查，不监听上游仓库或官网。合入 Cesium 更新或本地修改注释后，重新运行
文档构建才会发现变化。只统一换行，不忽略空格、链接或文字差异，所以纯编辑性变化也会
标记待复核。摘要不判断语义等价或中文译文是否正确，是否修改译文由维护者确认。

## 增补与复核

先构建最新文档，然后提取缺失或原文已变的候选：

```sh
node scripts/docs-i18n/catalog.mjs --source Build/SceneGIS/Documentation/translation-source.json --catalog Documentation/i18n/zh-CN/api --locale zh-CN --output Build/docs-i18n/zh-CN.pending.json
```

候选保留原文 source、选择器、当前摘要和空 text。填写并校对 text 后，按模块加入维护词条文件；
未填写的候选不可直接作为有效词条。复核变化时同时删除或修正已被替代的旧摘要词条。
构建不会自动更新维护文件或接受旧译文，也不会把未译字段统计为已译。
`translation-source.json` 和 `translation-report.json` 每次构建覆盖生成；受版本管理的
翻译词条不会被构建覆盖。这两个清单只反映原生英文 API。

翻译时参考 [术语表](zh-CN/glossary.json)。完整保留原文的坐标系、单位、取值范围、默认值、
限制和所有权语义。HTML 标签及属性、inline link 目标、code/pre 内容和反引号代码必须原样保留；
允许翻译链接显示文字。相同英文也必须结合所属 API 校对；上游复制粘贴错误可能让
相同句子指向不同类型，不能仅凭原文相同就自动复用译文。示例仅翻译 caption，代码及代码中的注释都不在翻译单元内。
UI 文案位于对应语言的 ui.json，只在复制到 Build 的模板中进行有界替换。

## SDK 消费

直接读取 Documentation/api-doclets.json 和 api-index.json。根元数据包含
`locale: "zh-CN"` 和 `sourceLocales: ["en-US", "zh-CN"]`，符号 id、类型、exportName
和相对 URL 保持原始身份。每个 doclet 的 sourceLocale 标识源码语言。
自有中文 doclet.i18n.sourceFields 指明直接维护的字段；原生英文 doclet.i18n 的
translatedFields/fallbackFields 指明翻译或保留原文的字段。示例代码与签名保持不变。
覆盖以自然语言字段计数，不能以页面数量或中文界面代替翻译完成度。

当前源码的 16,237 个 Cesium 原生字段已全部覆盖，missing/stale/unused 均为零。
纯数值和数学公式保持原样，其余字段使用中文说明；标识符、类型和示例代码不翻译。
SceneGIS 自有的 2,502 个中文字段直接来自源码，不计入原生翻译报告。
后续源码变化仍须重新构建并复核报告；完整覆盖测试会阻止新增缺口被当作完成版本交付。
