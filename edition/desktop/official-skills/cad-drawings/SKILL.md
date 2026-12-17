---
name: cad-drawings
description: 读取、统计、预览、转换和批量修改 CAD 图纸（DWG/DXF）。用户给出 .dxf/.dwg 文件，或要求“看看这张图纸”“统计图层/图块/门窗数量”“提取图纸里的文字和标注”“把图纸导出成图片”“批量改图层名/替换图纸文字”时使用。不用于从零绘制复杂工程图，也不操作正在运行的 AutoCAD。
metadata:
  eduwork:
    displayName: CAD 图纸
    displayDescription: 查看、统计、预览和批量修改 DWG/DXF 图纸。默认关闭；首次使用需下载约 30 MB 组件。
    group: assist
---

# CAD 图纸（DWG/DXF）

用随技能附带的 `scripts/dxf_tool.py`（基于 ezdxf）处理图纸。DXF 直接读写；DWG 借助本机的转换器读写，详见下文“DWG 文件”。所有结果以 JSON 输出；先读结果再向用户用中文总结，不要把整段 JSON 原样贴给用户。

## 准备 Python 环境（首次使用）

先调用 `load_workspace_dependencies`，使用结果中 `python` 的绝对路径创建独立虚拟环境，再装 `ezdxf` 和 `matplotlib`。这是官方桌面随包的 Python；不要假设版本、安装位置或 PATH，也不要直接向它安装包。以下命令中的 `pythonPath` 须替换为工具实际返回的路径。

- macOS / Linux：
  ```bash
  "$pythonPath" -m venv ~/.tokenworks/skills/cad-drawings/venv
  ~/.tokenworks/skills/cad-drawings/venv/bin/pip install -i https://mirrors.ustc.edu.cn/pypi/simple ezdxf matplotlib
  ```
  之后用 `~/.tokenworks/skills/cad-drawings/venv/bin/python` 运行脚本。
- Windows（PowerShell）：
  ```powershell
  & $pythonPath -m venv $HOME\.tokenworks\skills\cad-drawings\venv
  & $HOME\.tokenworks\skills\cad-drawings\venv\Scripts\pip.exe install -i https://mirrors.ustc.edu.cn/pypi/simple ezdxf matplotlib
  ```
  之后用 `$HOME\.tokenworks\skills\cad-drawings\venv\Scripts\python.exe` 运行脚本。

规则：
- 先检查虚拟环境是否已存在、能否 `import ezdxf`，已就绪就跳过安装。
- 虚拟环境无法启动（例如应用更新后自带 Python 版本变了）时，删除这个 venv 目录后按上面重建。
- 安装前告诉用户要装什么（约 30 MB 下载）、装在哪里。
- 旧版词元工坊没有该工具时，使用其已提供的 `DSH_OFFICE_PYTHON`；两者都没有时，报告缺少随包 Python，不猜测安装路径或自行下载安装包。
- 开发验收时把虚拟环境放在指定的隔离测试目录，不使用上述用户目录。
- 脚本退出码 `10` 表示缺少 ezdxf。

运行脚本时加 `-I` 参数，并用脚本的绝对路径（本技能目录下的 `scripts/dxf_tool.py`）。

## 命令

| 目的 | 命令 |
|---|---|
| 检查环境与 DWG 转换器 | `dxf_tool.py doctor` |
| DWG 与 DXF 互转 | `dxf_tool.py convert 图纸.dwg 图纸.dxf`（反向同理；写 DWG 可加 `--version R2018`） |
| 概况：版本、单位、范围、实体类型、图层 | `dxf_tool.py info 图纸.dxf` |
| 提取文字、属性、尺寸标注 | `dxf_tool.py texts 图纸.dxf [--layer 图层名]` |
| 图块插入统计（门、窗、设备等） | `dxf_tool.py blocks 图纸.dxf` |
| 导出预览图 | `dxf_tool.py render 图纸.dxf 输出.png`（也可 .svg/.pdf；布局用 `--layout 名称`） |
| 批量修改并另存 | `dxf_tool.py apply 图纸.dxf 方案.json 输出.dxf`（输入输出都可以是 .dwg） |

以上命令的输入都可以直接是 `.dwg`。

## 工作方式

1. **先看概况**：拿到图纸先跑 `info`，再按问题选 `texts` / `blocks`。图块名往往就是构件类型（如“门”“M1021”），统计数量时说明是按图块名统计的。
2. **要看图就导出预览**：用 `render` 导出 PNG，放在图纸旁边或用户指定的位置，并把图片给用户看。超大图纸可能较慢，先告诉用户。
3. **单位**：`info` 里的 `units` 决定尺寸含义。单位为“未指定”时不要猜，向用户确认。
4. **批量修改**：
   - 先把要做的修改写成方案（`方案.json`），用中文列给用户确认，再执行 `apply`。
   - 结果一律**另存为新文件**（例如 `原名-修改.dxf`），绝不覆盖原图；脚本也会拒绝覆盖。
   - 执行后复查：再跑一次 `info` 或 `texts` 核对修改数量，并导出预览让用户对比。
   - 支持的操作：`rename_layer`（改图层名）、`set_layer_color`（改图层颜色，AutoCAD 颜色号）、`move_layer`（把一个图层的实体移到另一图层）、`replace_text`（替换单行文字、多行文字和图块属性中的文字，可限定图层）。其他修改先说明暂不支持。
5. **损坏的图纸**：脚本会自动尝试修复读取，`info` 的 `repaired` 字段列出修复的问题，要告诉用户。

## DWG 文件

DWG 是 Autodesk 的专有格式，脚本通过本机已安装的转换器处理，按以下顺序自动选择：

1. **ODA File Converter**（推荐，免费，读写都可靠，支持到最新 DWG 版本）。
2. **LibreDWG**（开源，`dwg2dxf`）：只用于**读取**。它写 DWG 的功能还不稳定，脚本不会用它写 DWG。

处理 DWG 前先跑 `doctor`，看 `converters` 字段：

- **都没有**：告诉用户需要装一个转换器，说明用途，经用户同意后再装：
  - macOS 已有 Homebrew：可代为运行 `brew install libredwg`。
  - Linux：用系统包管理器搜索并安装 libredwg。
  - Windows，或需要输出 DWG：请用户自己到 Open Design Alliance 官网下载安装 ODA File Converter（需要用户本人接受其许可条款，不要代为下载或点击同意）。脚本会自动查找：Windows 读取安装记录（改过安装路径也能找到），并搜索 `Program Files\ODA\ODAFileConverter*`，有多个版本时用最新的；macOS 查找“应用程序”文件夹；Linux 查找常见位置和 PATH。装好后跑 `doctor`，`converters.oda` 显示找到的路径。仍找不到（例如解压版放在自定义目录）时，让用户告诉你 `ODAFileConverter` 可执行文件的位置，运行脚本时临时设置 `CAD_ODAFC=该路径`；不要让用户改系统环境变量，那样要重启应用才生效。
  - 也可以让用户在 AutoCAD、中望 CAD、浩辰 CAD 中“另存为”DXF，再继续。
- **只读需求**（看图、统计、提取文字、预览）：有任一转换器即可，直接把 .dwg 交给脚本。
- **输出 DWG**：只有装了 ODA File Converter 才写 DWG；否则脚本自动另存为同名 `.dxf` 并在 `note` 里说明。要把这一点告诉用户：DXF 用 AutoCAD 等软件都能打开，必要时在软件里再另存为 DWG。
- 转换得到的数据可能与原图略有出入（尤其是 LibreDWG 处理较新的 DWG、自定义对象或三维实体时）。统计结果要注明“DWG 经转换读取”，重要数据请用户在 CAD 软件中核对。

## 边界

- 只处理用户提供的文件；不联网下载图纸。
- 不修改原始文件；不操作正在运行的 CAD 软件。
- 图纸可能包含未公开的工程信息，不要把内容发送到外部服务。
