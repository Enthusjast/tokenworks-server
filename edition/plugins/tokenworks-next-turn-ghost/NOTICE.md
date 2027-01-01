# 来源与归属

本插件的代码是词元工坊本仓自己写的：`lib/prompt.js`、`lib/index.js`、`lib/client.js`、
`test/` 与两份 README 都没有复制任何第三方源码。

参考的只有**一个约定**：让对话模型在正常可见回答全部写完之后，在最后单独一行追加一条
CommonMark 链接引用定义（形如 `[tokenworks-next-turn]: # "TOKENWORKS_NEXT_TURN: 一句话"`），
引用定义在 CommonMark 里渲染为空，客户端再从最后一条助手文本里解析这一行。

- 参考项目：ryan9611/dsh-next-turn-ghost（MIT，https://github.com/ryan9611/dsh-next-turn-ghost）。
  只借鉴了「隐藏引用定义」这个思路；指令措辞、解析规则、按键判定、显示与设置页都是本仓重写。
- 该项目的跨会话历史扫描与本地个性化学习，本插件**一律没有实现**：不读会话存储、不写文件、
  不注册任何 HTTP 路由。

本插件自身的许可见 [LICENSE](LICENSE)（MIT，Copyright (c) 2026 USTC TokenWorks contributors）。

## 参考项目的许可全文（MIT）

Copyright (c) 2026

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
