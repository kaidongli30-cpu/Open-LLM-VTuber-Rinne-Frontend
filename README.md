# Open-LLM-VTuber-Rinne 桌面客户端

这是凛祢的桌面客户端仓库。正常使用不需要自己编译，下载安装程序即可。

## 最近更新

| 版本 | 发布日期 | 主要变化 |
| --- | --- | --- |
| [3.3.0](CHANGELOG.md#330---2026-12-31) | 2026-12-31 | 陪看过的片子，凛祢会记得剧情，聊到时能接着聊；说话更稳，吞字和念一半就停的情况少了；「今日花费」能看到钱花在哪些功能上。 |
| [3.2.0](CHANGELOG.md#320---2026-12-26) | 2026-12-26 | 新增「陪听」：你放歌的时候，凛祢会跟着一起听，随口聊两句。支持酷狗、网易云、QQ 音乐和哔哩哔哩的电脑客户端。 |
| [3.1.2](CHANGELOG.md#312---2026-12-25) | 2026-12-25 | 设置新增「换位置」：可以把凛祢整个搬到别的盘，聊天、日记、记忆和下好的文件都跟着走。 |
| [3.1.1](CHANGELOG.md#311---2026-12-24) | 2026-12-24 | 修复一个安全问题，建议所有 3.x 用户尽快更新。 |
| [3.1.0](CHANGELOG.md#310---2026-12-24) | 2026-12-24 | 聊天可选 Google 官方通道；设置新增「视频陪看」一页；陪看话更少，会聊配乐，认得前几集的人物；报错改成能看懂的话。 |
| [3.0.6](CHANGELOG.md#306---2026-12-20) | 2026-12-20 | 新增英文、日文界面和回复，语音始终是日语。英日支持页新增 Ko-fi。 |
| [3.0.5](CHANGELOG.md#305---2026-12-16) | 2026-12-16 | 修好第一次安装后语音识别起不来、卸载重装后填不了密钥、解压报错乱码；安装和启动时的报错改成能看懂的说明。 |
| [3.0.4](CHANGELOG.md#304---2026-12-13) | 2026-12-13 | 设置和桌宠右键菜单新增「支持开发者」。Windows 智能应用控制开启时会提示。 |
| [3.0.3](CHANGELOG.md#303---2026-12-12) | 2026-12-12 | 更新时补问是否导入旧资料，记忆页可发起导入。桌面和安装列表统一显示 Rinne's Eden。 |
| [3.0.2](CHANGELOG.md#302---2026-12-11) | 2026-12-11 | 预发布。能把 2.x 的聊天、日记、记忆、相册和设置搬过来；慢网下载不再中途放弃；出错提示更清楚；名字显示为 RinneEden。 |
| [3.0.1](CHANGELOG.md#301---2026-12-11) | 2026-12-11 | 预发布。修好了第一次打开时密钥框打不进字、粘贴不进的问题。 |
| [3.0.0](CHANGELOG.md#300---2026-12-10) | 2026-12-10 | 预发布。零安装：装好后第一次打开自动准备；新界面和设置窗口；客户端自己启动后台、确认日记、检查更新。 |
| [2.2.0](CHANGELOG.md#220---2026-11-01) | 2026-11-01 | 界面沿用上一版；配套后台加入 67 张 Live Mode 游戏场景背景和默认关闭的官方通道，减少每轮模型调用。 |
| [2.1.3](CHANGELOG.md#213---2026-10-26) | 2026-10-26 | 界面沿用上一版；配套后台修复新建聊天后的当天记忆、重复追问和视频中断处理。 |
| [2.1.2](CHANGELOG.md#212---2026-10-20) | 2026-10-20 | 修正“关于”页版本显示；配套后端改进记忆、资料查找和对话处理。 |
| [2.1.1](CHANGELOG.md#211---2026-09-30) | 2026-09-30 | 改善代理网络下的更新下载；配套后端修复旧版升级并改进记忆。 |

[查看客户端更新日志](CHANGELOG.md) · [查看完整功能更新](https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne/blob/main/CHANGELOG.md) · [下载 3.3.0（魔搭）](https://www.modelscope.cn/models/MoneShizuka/rinne-desktop) · [下载 3.3.0（GitHub）](https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne-Frontend/releases/tag/rinne-desktop-v3.3.0)

## 建议配置

| | 最低 | 推荐 |
|---|---|---|
| 系统 | Windows 10/11 64 位 | 同左 |
| 硬盘 | 空出 20 GB | 空出 30 GB |
| 内存 | 16 GB | 32 GB |
| 显卡 | 不需要 | NVIDIA 4 GB 以上（装显卡版语音，说话快约 3 倍） |
| 网络 | 第一次打开要下载约 5 GB；聊天要能连上 DeepSeek | 同左 |

处理器没有硬性要求，越快她开口前等得越短。

## 安装和启动

1. 打开魔搭或 GitHub 的下载页，下载 `open-llm-vtuber-3.3.0-setup.exe`（Windows 10/11 64 位，约 0.4 GB）。
2. 双击安装，可以选择安装到其他磁盘。Windows 提示“已保护你的电脑”时，点“更多信息”，再点“仍要运行”。
3. 第一次打开时选一个放凛祢文件的位置，程序自己下载运行文件；下好后在设置窗口填一把 DeepSeek 密钥就能聊天。

详细步骤和常见问题见[后台仓库的 README](https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne#readme)。

## 从旧版更新

下载安装新版，第一次打开时点「选择旧版文件夹」，选原来的凛祢文件夹，聊天、日记、记忆就搬过来了；之后也能从「设置 › 记忆」或「设置 › 通用 › 高级 › 从旧版导入」开始。

## 想修改客户端代码

- `source`：桌面客户端源码，开发方法见 [source/README.md](source/README.md)。
- 根目录的 `index.html` 等文件：供后端使用的前端构建文件。

本项目基于 [Open-LLM-VTuber-Web](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber-Web)。许可证见 [LICENSE](LICENSE)。

如果你喜欢凛祢，可以[支持开发者](https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne#支持开发者)。

作者：<img src="docs/images/avatar-moneshizuka.png" alt="" width="26" height="26" align="middle"> MoneShizuka（いざよい_みく）、<img src="docs/images/avatar-claude.png" alt="" width="26" height="26" align="middle"> Claude（Anthropic）、<img src="docs/images/avatar-codex.png" alt="" width="26" height="26" align="middle"> Codex（OpenAI）<br>
<sub>头像图：@hhxk233（Claude、Codex）、@date_a_sketch（MoneShizuka）</sub>
