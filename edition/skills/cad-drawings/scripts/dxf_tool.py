#!/usr/bin/env python3
"""DXF/DWG 图纸的只读分析、预览导出和另存式批量修改。

DWG 通过本机的转换器读写：优先 ODA File Converter，其次 LibreDWG（dwg2dxf）。
可用环境变量 CAD_ODAFC 或 CAD_DWG2DXF 指定可执行文件路径。

用法：
  dxf_tool.py doctor
  dxf_tool.py convert  <in.dwg|in.dxf> <out.dxf|out.dwg> [--version R2018]
  dxf_tool.py info     <in.dxf>
  dxf_tool.py texts    <in.dxf> [--layer L]
  dxf_tool.py blocks   <in.dxf>
  dxf_tool.py render   <in.dxf> <out.png|out.svg|out.pdf> [--layout NAME]
  dxf_tool.py apply    <in.dxf> <plan.json> <out.dxf>

apply 的 plan.json 是操作数组，支持：
  {"op": "rename_layer", "from": "A", "to": "B"}
  {"op": "set_layer_color", "layer": "A", "color": 1}
  {"op": "replace_text", "find": "旧", "replace": "新", "layer": "可选"}
  {"op": "move_layer", "from": "A", "to": "B"}        # 把 A 层实体移到 B 层
输出一律另存，不覆盖输入文件。结果以 JSON 打印到标准输出。
"""
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter

try:
    import ezdxf
    from ezdxf import recover
except ImportError:
    print(json.dumps({"error": "missing-ezdxf", "hint": "先按 SKILL.md 准备 Python 环境"}, ensure_ascii=False))
    sys.exit(10)


def is_dwg(path):
    return path.lower().endswith(".dwg")


def _version_key(path):
    # "ODAFileConverter 26.4.0" -> (26, 4, 0)，用于挑最新版本
    name = os.path.basename(os.path.dirname(path))
    return tuple(int(x) for x in re.findall(r"\d+", name)[:3]) or (0,)


def _odafc_from_registry():
    """Windows：从卸载信息里读 ODA 的实际安装位置，用户改过安装路径也能找到。"""
    try:
        import winreg
    except ImportError:
        return []
    found = []
    roots = [(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
             (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
             (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall")]
    for hive, base in roots:
        try:
            with winreg.OpenKey(hive, base) as root:
                for i in range(winreg.QueryInfoKey(root)[0]):
                    try:
                        with winreg.OpenKey(root, winreg.EnumKey(root, i)) as key:
                            name = winreg.QueryValueEx(key, "DisplayName")[0]
                            if "ODA File Converter" not in name and "ODAFileConverter" not in name:
                                continue
                            for field in ("InstallLocation", "DisplayIcon"):
                                try:
                                    value = winreg.QueryValueEx(key, field)[0].split(",")[0].strip('" ')
                                except OSError:
                                    continue
                                exe = value if value.lower().endswith(".exe") else os.path.join(value, "ODAFileConverter.exe")
                                if os.path.basename(exe).lower() == "odafileconverter.exe":
                                    found.append(exe)
                    except OSError:
                        continue
        except OSError:
            continue
    return found


def find_odafc():
    """按顺序找 ODA File Converter，返回可执行文件路径或 None。"""
    custom = os.environ.get("CAD_ODAFC")
    if custom and os.path.isfile(custom):
        return custom
    candidates = []
    if sys.platform == "win32":
        candidates += _odafc_from_registry()
        for env in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"):
            base = os.environ.get(env)
            if base:
                candidates += sorted(glob.glob(os.path.join(base, "ODA", "ODAFileConverter*", "ODAFileConverter.exe")),
                                     key=_version_key, reverse=True)
    elif sys.platform == "darwin":
        for apps in ("/Applications", os.path.expanduser("~/Applications")):
            candidates += sorted(glob.glob(os.path.join(apps, "ODAFileConverter*.app", "Contents", "MacOS", "ODAFileConverter")),
                                 reverse=True)
    else:
        candidates += ["/usr/bin/ODAFileConverter", "/usr/local/bin/ODAFileConverter"]
        candidates += sorted(glob.glob("/opt/ODAFileConverter*/ODAFileConverter"), key=_version_key, reverse=True)
    candidates.append(shutil.which("ODAFileConverter") or "")
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


def odafc():
    try:
        from ezdxf.addons import odafc as mod
    except ImportError:
        return None
    path = find_odafc()
    if not path:
        return None
    ezdxf.options.set("odafc-addon", "win_exec_path" if sys.platform == "win32" else "unix_exec_path", path)
    try:
        return mod if mod.is_installed() else None
    except Exception:
        return None


def libredwg(tool):
    custom = os.environ.get("CAD_DWG2DXF")
    if custom and tool == "dwg2dxf" and os.path.isfile(custom):
        return custom
    if custom and tool == "dxf2dwg":
        sibling = os.path.join(os.path.dirname(custom), "dxf2dwg" + (".exe" if sys.platform == "win32" else ""))
        if os.path.isfile(sibling):
            return sibling
    return shutil.which(tool)


def converters():
    return {"oda": find_odafc() if odafc() else None, "libredwg_read": libredwg("dwg2dxf"), "libredwg_write": libredwg("dxf2dwg")}


class NoConverter(Exception):
    pass


class RefuseOverwrite(Exception):
    pass


def same_file_path(a, b):
    try:
        if os.path.exists(a) and os.path.exists(b) and os.path.samefile(a, b):
            return True
    except OSError:
        pass
    return os.path.normcase(os.path.realpath(a)) == os.path.normcase(os.path.realpath(b))


def dwg_to_doc(path):
    oda = odafc()
    if oda:
        return oda.readfile(path), "oda"
    tool = libredwg("dwg2dxf")
    if not tool:
        raise NoConverter("读取 DWG 需要 ODA File Converter 或 LibreDWG，见 SKILL.md")
    src = os.path.abspath(path)
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "converted.dxf")
        run = subprocess.run([tool, "-y", "-o", out, src], capture_output=True, text=True, timeout=300)
        if not os.path.isfile(out):
            raise ezdxf.DXFError("LibreDWG 转换失败：" + (run.stderr or run.stdout)[-500:])
        try:
            doc, auditor = recover.readfile(out)
        except (ValueError, ezdxf.DXFError) as exc:
            raise ezdxf.DXFError("LibreDWG 转换结果无法读取（%s），建议安装 ODA File Converter 或在 CAD 软件中另存为 DXF" % exc)
    return doc, "libredwg"


def save(doc, out, version=None, source_path=None):
    """保存为 DXF 或 DWG；返回实际写出的路径和说明。"""
    if not is_dwg(out):
        if source_path and same_file_path(source_path, out):
            raise RefuseOverwrite("输出必须另存为新文件")
        doc.saveas(out)
        return out, None
    oda = odafc()
    if oda:
        if source_path and same_file_path(source_path, out):
            raise RefuseOverwrite("输出必须另存为新文件")
        oda.export_dwg(doc, out, version=version or "R2018", replace=True)
        return out, None
    # LibreDWG 写 DWG 仍属实验功能，可能丢失内容；改存 DXF，避免交出损坏的图纸。
    fallback = out[:-4] + ".dxf"
    if source_path and same_file_path(source_path, fallback):
        raise RefuseOverwrite("输出必须另存为新文件")
    doc.saveas(fallback)
    return fallback, "未安装 ODA File Converter，无法可靠写出 DWG，已另存为 DXF（AutoCAD 等软件都能打开）"


def load(path):
    if is_dwg(path):
        doc, via = dwg_to_doc(path)
        return doc, ["DWG 经 %s 转换读取" % via]
    try:
        return ezdxf.readfile(path), []
    except ezdxf.DXFStructureError:
        doc, auditor = recover.readfile(path)
        return doc, [str(e.message) for e in auditor.errors][:20]


def text_of(e):
    t = e.dxftype()
    if t == "TEXT" or t == "ATTRIB":
        return e.dxf.text
    if t == "MTEXT":
        return e.plain_text()
    return None


def cmd_info(path):
    doc, repaired = load(path)
    msp = doc.modelspace()
    types = Counter(e.dxftype() for e in msp)
    per_layer = Counter(e.dxf.layer for e in msp)
    layers = [
        {"name": l.dxf.name, "color": l.color, "on": l.is_on(), "frozen": l.is_frozen(),
         "entities": per_layer.get(l.dxf.name, 0)}
        for l in doc.layers
    ]
    try:
        from ezdxf import bbox
        box = bbox.extents(msp, fast=True)
        extents = {"min": list(box.extmin)[:2], "max": list(box.extmax)[:2]} if box.has_data else None
    except Exception:
        extents = None
    units = {0: "未指定", 1: "英寸", 2: "英尺", 4: "毫米", 5: "厘米", 6: "米"}.get(doc.units, str(doc.units))
    return {
        "file": path, "dxfversion": doc.dxfversion, "units": units, "extents": extents,
        "entities": dict(types.most_common()), "layers": layers,
        "layouts": [l.name for l in doc.layouts], "repaired": repaired,
    }


def _effective_attrib_layer(attrib, ins):
    a_layer = attrib.dxf.get("layer")
    return a_layer if a_layer not in (None, "0") else ins.dxf.get("layer")


def cmd_texts(path, layer=None):
    doc, _ = load(path)
    rows = []
    for e in doc.modelspace():
        if e.dxftype() == "INSERT":
            for a in e.attribs:
                eff_layer = _effective_attrib_layer(a, e)
                if layer and eff_layer != layer:
                    continue
                rows.append({"type": "ATTRIB", "layer": eff_layer, "block": e.dxf.name,
                             "tag": a.dxf.tag, "text": a.dxf.text})
            continue
        if layer and e.dxf.layer != layer:
            continue
        if e.dxftype() == "DIMENSION":
            try:
                rows.append({"type": "DIMENSION", "layer": e.dxf.layer,
                             "text": e.dxf.text or "", "measurement": round(e.get_measurement(), 4)})
            except Exception:
                pass
            continue
        s = text_of(e)
        if s:
            rows.append({"type": e.dxftype(), "layer": e.dxf.layer, "text": s})
    return {"count": len(rows), "texts": rows}


def cmd_blocks(path):
    doc, _ = load(path)
    counts = Counter(e.dxf.name for e in doc.modelspace().query("INSERT"))
    return {"inserts": [{"block": k, "count": v} for k, v in counts.most_common()]}


def cmd_render(path, out, layout=None):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from ezdxf.addons.drawing import RenderContext, Frontend
    from ezdxf.addons.drawing.matplotlib import MatplotlibBackend
    from ezdxf.addons.drawing.config import Configuration, BackgroundPolicy
    doc, _ = load(path)
    space = doc.layouts.get(layout) if layout else doc.modelspace()
    fig = plt.figure(figsize=(16, 12))
    ax = fig.add_axes([0, 0, 1, 1])
    cfg = Configuration(background_policy=BackgroundPolicy.WHITE)
    Frontend(RenderContext(doc), MatplotlibBackend(ax), config=cfg).draw_layout(space, finalize=True)
    # 构造线（XLINE/RAY）无限长，会把自动取景拉偏；按有限图形的范围重新取景。
    try:
        from ezdxf import bbox
        box = bbox.extents((e for e in space if e.dxftype() not in ("XLINE", "RAY")), fast=True)
        if box.has_data:
            w, h = box.size.x, box.size.y
            pad = max(w, h) * 0.03 or 1
            ax.set_xlim(box.extmin.x - pad, box.extmax.x + pad)
            ax.set_ylim(box.extmin.y - pad, box.extmax.y + pad)
            ax.set_aspect("equal", adjustable="box")
    except Exception:
        pass
    fig.savefig(out, dpi=150)
    plt.close(fig)
    return {"output": out, "bytes": os.path.getsize(out)}


def cmd_apply(path, plan_path, out):
    if same_file_path(path, out):
        return {"error": "refuse-overwrite", "hint": "输出必须另存为新文件"}
    with open(plan_path, encoding="utf-8") as f:
        plan = json.load(f)
    if not isinstance(plan, list) or not all(isinstance(step, dict) for step in plan):
        return {"error": "invalid-plan", "message": "plan.json 必须是操作对象数组"}
    doc, _ = load(path)
    msp = doc.modelspace()
    log = []
    for step in plan:
        op = step.get("op")
        if op == "rename_layer":
            doc.layers.get(step["from"]).rename(step["to"])
            log.append({"op": op, "from": step["from"], "to": step["to"]})
        elif op == "set_layer_color":
            doc.layers.get(step["layer"]).color = int(step["color"])
            log.append({"op": op, "layer": step["layer"]})
        elif op == "move_layer":
            if step["to"] not in doc.layers:
                doc.layers.add(step["to"])
            n = 0
            # 逐个比对图层名，不把 plan.json 的取值拼进 ezdxf 查询表达式。
            for e in list(msp):
                if e.dxf.get("layer") == step["from"]:
                    e.dxf.layer = step["to"]
                    n += 1
            log.append({"op": op, "moved": n})
        elif op == "replace_text":
            n = 0
            target_layer = step.get("layer")
            for e in msp.query("TEXT MTEXT"):
                if target_layer and e.dxf.layer != target_layer:
                    continue
                if e.dxftype() == "TEXT" and step["find"] in e.dxf.text:
                    e.dxf.text = e.dxf.text.replace(step["find"], step["replace"])
                    n += 1
                elif e.dxftype() == "MTEXT" and step["find"] in e.text:
                    e.text = e.text.replace(step["find"], step["replace"])
                    n += 1
            for ins in msp.query("INSERT"):
                for a in ins.attribs:
                    if target_layer and _effective_attrib_layer(a, ins) != target_layer:
                        continue
                    if step["find"] in a.dxf.text:
                        a.dxf.text = a.dxf.text.replace(step["find"], step["replace"])
                        n += 1
            log.append({"op": op, "replaced": n})
        else:
            return {"error": "unknown-op", "op": op}
    written, note = save(doc, out, source_path=path)
    res = {"output": written, "steps": log}
    if note:
        res["note"] = note
    return res


def cmd_convert(path, out, version=None):
    if same_file_path(path, out):
        return {"error": "refuse-overwrite", "hint": "输出必须另存为新文件"}
    doc, notes = load(path)
    written, note = save(doc, out, version, source_path=path)
    res = {"output": written, "dxfversion": doc.dxfversion, "notes": notes}
    if note:
        res["note"] = note
    return res


def main(argv):
    if not argv or (argv[0] != "doctor" and len(argv) < 2):
        print(__doc__)
        return 2
    cmd, args = argv[0], list(argv[1:])
    opt = {}
    for flag, key in (("--layer", "layer"), ("--version", "version"), ("--layout", "layout")):
        if flag in args:
            i = args.index(flag)
            if i + 1 >= len(args):
                print(json.dumps({"error": "invalid-arguments", "message": f"缺少 {flag} 参数值"}, ensure_ascii=False))
                return 2
            opt[key] = args[i + 1]
            del args[i:i + 2]
    required = {"doctor": 0, "info": 1, "texts": 1, "blocks": 1, "convert": 2, "render": 2, "apply": 3}
    if cmd not in required:
        print(__doc__)
        return 2
    if len(args) < required[cmd]:
        print(json.dumps({"error": "invalid-arguments", "message": f"命令 {cmd} 至少需要 {required[cmd]} 个参数"}, ensure_ascii=False))
        return 2
    try:
        if cmd == "doctor":
            res = {"ezdxf": ezdxf.__version__, "converters": converters()}
        elif cmd == "convert":
            res = cmd_convert(args[0], args[1], opt.get("version"))
        elif cmd == "info":
            res = cmd_info(args[0])
        elif cmd == "texts":
            res = cmd_texts(args[0], opt.get("layer"))
        elif cmd == "blocks":
            res = cmd_blocks(args[0])
        elif cmd == "render":
            res = cmd_render(args[0], args[1], opt.get("layout"))
        elif cmd == "apply":
            res = cmd_apply(args[0], args[1], args[2])
    except RefuseOverwrite as exc:
        res = {"error": "refuse-overwrite", "hint": str(exc)}
    except NoConverter as exc:
        res = {"error": "missing-dwg-converter", "message": str(exc), "converters": converters()}
    except (IOError, ezdxf.DXFError, subprocess.SubprocessError, KeyError, ValueError, TypeError, json.JSONDecodeError) as exc:
        res = {"error": type(exc).__name__, "message": str(exc)}
    print(json.dumps(res, ensure_ascii=False, indent=1))
    return 1 if "error" in res else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
