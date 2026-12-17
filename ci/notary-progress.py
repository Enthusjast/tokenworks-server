#!/usr/bin/env python3
# 给 notarytool submit 的上传进度补上速度和预计剩余时间；原始输出另存到参数给的日志文件。
#
#   notarytool submit … | notary-progress.py <日志文件>
#
# 认不出的行原样打印，进度格式变了也不影响提交本身。
import codecs, os, re, sys, time

log = open(sys.argv[1], "w")
tty = sys.stdout.isatty()
noise = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x04|\^D|\x08")
progress = re.compile(r"([\d.]+)%\s*\(([\d.]+)\s*([KMGT]?B|bytes) of ([\d.]+)\s*([KMGT]?B|bytes)\)", re.I)
scale = {"B": 1, "BYTES": 1, "KB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12}
samples = []  # (时间, 已传字节)：最近 15 秒算当前速度，第一条算平均速度
first = None
shown = 0.0
active = False


def size(n):
    return f"{n / 1e6:.0f} MB"


def rate(n):
    return f"{n / 1e6:.1f} MB/s" if n >= 1e6 else f"{n / 1e3:.0f} KB/s"


def show(line):
    global first, shown, active
    m = progress.search(line)
    if not m:
        if active:
            sys.stdout.write("\n")
            active = False
        print(line, flush=True)
        return
    now = time.monotonic()
    done, total = float(m[2]) * scale[m[3].upper()], float(m[4]) * scale[m[5].upper()]
    first = first or (now, done)
    samples.append((now, done))
    while len(samples) > 2 and now - samples[0][0] > 15:
        samples.pop(0)
    # 终端里每秒刷新一行；CI 日志里每 30 秒记一行。
    if now - shown < (1 if tty else 30) and done < total:
        return
    shown = now
    t0, d0 = samples[0]
    current = (done - d0) / (now - t0) if now > t0 else 0
    average = (done - first[1]) / (now - first[0]) if now > first[0] else 0
    text = f"上传 {m[1]}%  {size(done)} / {size(total)}  当前 {rate(current)}  平均 {rate(average)}"
    if 0 < current and done < total:
        left = int((total - done) / current)
        text += f"  剩余约 {left // 60} 分 {left % 60:02d} 秒"
    if tty:
        sys.stdout.write("\r\x1b[2K" + text)
        active = True
    else:
        sys.stdout.write(text + "\n")
    sys.stdout.flush()


decode = codecs.getincrementaldecoder("utf-8")(errors="replace").decode
pending = ""
while chunk := os.read(0, 65536):
    text = decode(chunk)
    log.write(text)
    log.flush()
    # notarytool 在终端里用回车或光标控制序列原地刷新进度：两者都当作换行。
    *lines, pending = re.split(r"[\r\n]|\x1b\[[0-9;?]*[A-Za-z]", pending + text)
    for line in lines:
        line = noise.sub("", line)
        if line.strip():
            show(line)
if noise.sub("", pending).strip():
    show(noise.sub("", pending))
if active:
    print()
