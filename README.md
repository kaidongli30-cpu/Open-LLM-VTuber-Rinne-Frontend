# Open-LLM-VTuber-Rinne 桌面客户端

这是凛祢的桌面客户端仓库。正常使用不需要自己编译，下载安装程序即可。

## 最近更新

| 版本 | 发布日期 | 主要变化 |
| --- | --- | --- |
| [3.0.3](CHANGELOG.md#303---2026-12-12) | 2026-12-12 | 预发布。更新时补问是否导入旧资料，记忆页可发起导入。桌面和安装列表统一显示 Rinne's Eden。 |
| [3.0.2](CHANGELOG.md#302---2026-12-11) | 2026-12-11 | 预发布。能把 2.x 的聊天、日记、记忆、相册和设置搬过来；慢网下载不再中途放弃；出错提示更清楚；名字显示为 RinneEden。 |
| [3.0.1](CHANGELOG.md#301---2026-12-11) | 2026-12-11 | 预发布。修好了第一次打开时密钥框打不进字、粘贴不进的问题。 |
| [3.0.0](CHANGELOG.md#300---2026-12-10) | 2026-12-10 | 预发布。零安装：装好后第一次打开自动准备；新界面和设置窗口；客户端自己启动后台、确认日记、检查更新。 |
| [2.2.0](CHANGELOG.md#220---2026-11-01) | 2026-11-01 | 界面沿用上一版；配套后台加入 67 张 Live Mode 游戏场景背景和默认关闭的官方通道，减少每轮模型调用。 |
| [2.1.3](CHANGELOG.md#213---2026-10-26) | 2026-10-26 | 界面沿用上一版；配套后台修复新建聊天后的当天记忆、重复追问和视频中断处理。 |
| [2.1.2](CHANGELOG.md#212---2026-10-20) | 2026-10-20 | 修正“关于”页版本显示；配套后端改进记忆、资料查找和对话处理。 |
| [2.1.1](CHANGELOG.md#211---2026-09-30) | 2026-09-30 | 改善代理网络下的更新下载；配套后端修复旧版升级并改进记忆。 |

[查看客户端更新日志](CHANGELOG.md) · [查看完整功能更新](https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne/blob/main/CHANGELOG.md) · [下载 3.0.3（魔搭）](https://www.modelscope.cn/models/MoneShizuka/rinne-desktop) · [下载 3.0.3（GitHub）](https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne-Frontend/releases/tag/rinne-desktop-v3.0.3)

## 安装和启动

1. 打开魔搭或 GitHub 的下载页，下载 `open-llm-vtuber-3.0.3-setup.exe`（Windows 10/11 64 位，约 0.4 GB）。
2. 双击安装，可以选择安装到其他磁盘。Windows 提示“已保护你的电脑”时，点“更多信息”，再点“仍要运行”。
3. 第一次打开时选一个放凛祢文件的位置，程序自己下载运行文件；下好后在设置窗口填一把 DeepSeek 密钥就能聊天。

详细步骤和常见问题见[后台仓库的 README](https://github.com/kaidongli30-cpu/Open-LLM-VTuber-Rinne#readme)。3.0.3 是预发布版本。

## 从旧版更新

下载安装新版，第一次打开时点「选择旧版文件夹」，选原来的凛祢文件夹，聊天、日记、记忆就搬过来了；之后也能从「设置 › 记忆」或「设置 › 通用 › 高级 › 从旧版导入」开始。

## 想修改客户端代码

- `source`：桌面客户端源码，开发方法见 [source/README.md](source/README.md)。
- 根目录的 `index.html` 等文件：供后端使用的前端构建文件。

本项目基于 [Open-LLM-VTuber-Web](https://github.com/Open-LLM-VTuber/Open-LLM-VTuber-Web)。许可证见 [LICENSE](LICENSE)。
