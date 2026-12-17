# 模型请求总并发

[English](README_EN.md)

通过官方 `llm/stream` 扩展点维护 FIFO 请求队列。默认总计 3 路；当前 Host 的主会话、子智能体、工作流和压缩等辅助请求共同使用名额。限制实际模型请求流，工具执行和等待子智能体期间不占名额，避免嵌套任务死锁。

设置 → 通用设置 → 模型请求总并发，输入 1–64 的整数，离开输入框或按回车即保存。降低上限不打断已有请求，提高上限会继续处理等待队列。取消的等待请求退出队列，异常或提前结束流释放名额。留空并保存恢复发行默认值。

本迁移版沿用原生 lib/native.js 和官方 volatile 配置，偏好写入隔离应用目录的 profiles/desktop/cordis.patch.yml，不依赖 EduWork 环境变量或服务。旧数据导入器保留已保存的总上限，将旧 maxParallelSubagents: N 换算为 N + 1；空配置继续继承默认值。原文件及备份保留。子智能体数量与工作流任务数是独立设置。

本队列不限制其他客户端、独立进程直接调用 HTTP、图像生成或 TTS；不能代替服务端账号配额。

学校发行另将官方 `subagent.maxActiveSubagents` 默认设为 2，沿用旧版；用户已保存的数量优先，旧数据导入按官方范围保留正安全整数偏好。`tools/probes/probe-subagent-defaults.mjs <校园构建目录>` 使用官方运行时与合成模型流验证两个子代理运行时拒绝第三个、提高上限立即生效及重启保留偏好。

完成官方依赖准备后，在学校仓库根目录设置 PowerShell 变量 $env:EDUWORK_TEST_RUNTIME = $PWD.Path，再运行 node --test edition/plugins/dsh-request-concurrency/test/concurrency.test.mjs。变量名沿用原检查，路径指向本仓，不是 EduWork。检查使用真实官方 Loader、LLM、Settings、磁盘偏好和导入器；模型输入为合成请求，不读取真实凭据或调用学校模型。来源及复核见 [NOTICE.md](NOTICE.md)。
