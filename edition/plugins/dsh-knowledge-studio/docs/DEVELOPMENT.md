# 开发与检查

在词元工坊根目录运行 `tools/Build-Desktop.ps1 -DevelopmentOnly`，再运行 `tools/Check-Campus.ps1`。实际目录记录在 `.local/desktop-build.json`。

`lib/` 大部分是维护源码；客户端、PDF runtime 和视频模板由脚本生成。依赖和运行时由仓库构建准备。

改数据库时保留已有文件格式与并发测试；改 Office、视频或语音时运行对应真实文件检查。界面和模型生成在开发应用验收。历史模拟结果不替代真实应用结果。

运行命令和当前限制统一记录在[构建与验收](https://git.ustc.edu.cn/wangfeng/tokenworks/-/blob/dev/docs/official-desktop/CICD.md)。包级测试入口见 `package.json`。
