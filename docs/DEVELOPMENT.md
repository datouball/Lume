# 开发与发布

## 代码位置

| 位置 | 职责 |
| --- | --- |
| `src/zotero/entry.ts`、`runtime.ts` | 等待 Zotero 初始化，注册阅读器事件，为每个附件共享一个 Book，关闭最后一个阅读器时释放监听和缓存对象。 |
| `src/zotero/reader.ts` | 复制选区、挂载侧栏、处理拖动与临时高亮。直接依赖阅读器的内部视图和字符几何信息。 |
| `src/core/text.ts`、`terms.ts` | 用 Intl.Segmenter 分句，按字符坐标定位，处理术语边界、重叠、公式和引用标记。 |
| `src/core/book.ts`、`services.ts` | 复用译文、串行排队、检查迟到结果，协调术语更新与批注写入。 |
| `src/zotero/annotations.ts`、`storage.ts`、`translators.ts` | 调用 Zotero 原生批注接口，管理配置、独立 SQLite 连接、登录管理器及翻译适配。 |
| `src/ui/` | 插件与试读页共用的 Shadow DOM 界面和样式。 |
| `demo/`、`tests/fixtures/` | 自写英文例句、示例译文和两页文字型 PDF。试读使用 HTML 原文和预设对应关系。 |

原文页继续由 Zotero 渲染。微光挂在阅读器旁边，不移动 PDF 浏览器节点。Zotero 升级后，优先复测 `_iframe`、`_internalReader`、`_pdfPages`、`_highlightedPosition` 和批注通知中的 `instanceID`。字符数据不可靠时退回整段定位。临时高亮不可用时仍可尝试单击跳转。

## 构建与检查

```sh
npm ci --ignore-scripts
npm run format:check
npm run check
npm run test:ui
```

`check` 依次执行 TypeScript 检查、Node 测试、构建和产物校验。构建用 esbuild 打包并以固定时间戳压缩。XPI 仅含 `bootstrap.js`、`manifest.json` 和 `icon.svg`。分发 ZIP 还包含校验文件、试读页、样例与中文指南。校验脚本核对版本、大小、入口、压缩包清单、各文件内容和 SHA-256，检查试读页不引用外部脚本，并排查已知的测试数据和本机路径。

界面测试通过 Playwright 打开本地文件，关闭浏览器网络并检查意外请求、脚本异常和横向溢出。macOS 默认使用已安装的 Chrome，也可设置 `BROWSER_PATH`。Linux 可先执行以下命令安装测试浏览器。

```sh
./node_modules/.bin/playwright-core install --with-deps chromium --only-shell
```

修改例句时，先更新 `demo/reading.json`，再用带 ReportLab 的 Python 运行 `python3 scripts/sample.py`，检查两页排版与真实选区。日常构建直接读取已有样例，无需 Python。

## 隔离的 Zotero 验收

```sh
npm run build
npm run test:zotero
```

默认使用 macOS 应用路径，其他位置通过 `ZOTERO_BIN` 指定可执行文件。运行器创建临时配置、数据目录、测试扩展和本机 HTTP 响应服务，启动独立的无界面实例。驱动先核对当前配置目录与数据目录，再导入样例。结果和截图保存在已忽略的 `test-results/zotero/`。正常结束和测试断言失败后都会清理临时实例的工作目录。

- 默认替身只实现 Translate for Zotero 的调用接口。设置 `TRANSLATE_XPI` 后，将指定的原插件安装文件复制到临时配置中，在 HTTP 层返回预设响应，同时实测原插件选项入口。不要将第三方 XPI 提交到仓库。
- `LUME_HOT=1` 会在打开样例后用 Zotero 的 AddonManager 从文件安装微光。默认模式在启动前把 XPI 放进临时扩展目录。两者都测试重启以及停用、重新启用。
- `LUME_LONG=1` 要求 Python 环境装有 pypdf，可通过 `PYTHON` 指定解释器。它把两页样例重复 50 次，向临时侧栏缓存预置 350 个句子位置，检查打开、跨页跳转和同一句话的不同位置。这个测试不产生 350 次翻译。
- AI 测试只向随机本机端口发送固定例句和一条样例原文，验证请求路径、模型、消息和模拟密钥。常规测试不会调用真实提供商，无法据此推断线上可用性或翻译质量。

```sh
TRANSLATE_XPI="/path/to/translate.xpi" LUME_HOT=1 LUME_LONG=1 npm run test:zotero
```

## 发布到 GitHub

`package.json` 的 `private` 字段用于防止意外发布 npm 包。仓库不包含第三方翻译插件、私人文献、用户配置或真实密钥。公开发布前由维护者确定仓库名、可见性与许可证。保留插件 ID 可让原有用户升级。

1. 保持 `package.json`、`package-lock.json` 和 `addon/manifest.json` 中的版本一致。运行上述检查。
2. 普通构建的 `update_url` 使用保留域名 `lume.invalid`。Zotero 10.0.11 要求清单包含此字段。这种包需手动安装新版本。
3. 需要通过公开 GitHub Releases 提供更新时，将 `LUME_RELEASE_REPO` 设为实际的 `owner/repository`，以下命令只在本机构建。生成清单后，用匹配版本的标签，例如 `v0.1.0`。
4. 在同一个正式版本里提供 XPI、它的 SHA-256 文件、`updates.json` 和 ZIP。更新清单中的链接使用 `releases/download/v版本号/`，更新入口指向 `releases/latest/download/updates.json`。本地包不会自动接入这个更新地址。

```sh
LUME_RELEASE_REPO=owner/repository npm run check
```

[构建工作流](../.github/workflows/check.yml) 在推送、拉取请求和手动触发时使用只读仓库权限。它通过 [checkout](https://github.com/actions/checkout) 和 [setup-node](https://github.com/actions/setup-node) 准备环境，完成构建和离线界面检查，再通过 [upload-artifact](https://github.com/actions/upload-artifact) 保存构建产物。只有匹配版本的标签构建才生成该仓库的更新清单。工作流不创建 Release，不推送代码，也不在云端启动 Zotero。

## 提交前

检查 `git status --short` 和 `git diff --cached --stat`。日志可能含选区文字、临时目录和第三方请求参数，不应上传。人工复查 README 截图是否只含样例。若需要移除本机 API 凭证，在微光里删除对应的 AI 服务，无需改动 Zotero 文献库。
