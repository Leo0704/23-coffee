#!/usr/bin/env python3
"""
中文字体子集化 —— 把「霞鹜文楷」从 24MB 压到 ~1.1MB（2026-12-11 曾试站酷快乐体、龙藏体均不合眼缘，已恢复本字体）。

为什么要做（微信官方文档原话）：
    「引入中文字体，体积过大时会发生错误，建议抽离出部分中文，减少体积，或者用图片替代」
24MB 的中文字体每次冷启动都要拉，而且部分机型会直接加载失败。

保留哪些字（三部分并集）：
  1. 本仓库里出现过的**所有字符**（小程序 WXML/WXSS/TS + 后端源码 + 种子文案）
     —— 保证当前界面 100% 不缺字；
  2. **GB2312 一级汉字（3755 字）** —— 覆盖 99.7% 的中文，
     因为字体也用在店主/顾客自己填的文本上（商品名、券名、昵称、收货人），
     只留静态字会让新填的文本掉字体；
  3. ASCII + 中文标点 + 全角符号 + 常用图形符号（¥ ℃ ♡ → 等）。

用法（需要 python3 + fonttools）：
    pip install fonttools brotli
    python scripts/subset-font.py

输入：backend/uploads/fonts/hand-cn.ttf   （原始字体，需自行下载 LXGW WenKai v1.522）
输出：backend/uploads/fonts/hand-cn.woff  （子集，小程序实际加载的文件；沿用旧文件名，换字只改内容 + FONT_VERSION）

注意：输出用 **WOFF** 而非 WOFF2 —— 微信官方文档写明
「建议格式为 TTF 和 WOFF，WOFF2 在低版本的 iOS 上会不兼容」。
"""
import os
import sys

try:
    from fontTools import subset
except ImportError:
    sys.exit("缺少 fonttools：pip install fonttools brotli")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "backend/uploads/fonts/hand-cn.ttf")
OUT = os.path.join(ROOT, "backend/uploads/fonts/hand-cn.woff")

SCAN_EXT = ("ts", "js", "mjs", "wxml", "wxss", "json", "prisma", "md", "sql")
SKIP_DIRS = {"node_modules", ".git", "dist", ".workbuddy", "logs", "uploads"}


def repo_chars() -> set:
    """扫全仓库，收集所有出现过的字符。"""
    chars = set()
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        for fn in filenames:
            if fn.rsplit(".", 1)[-1] not in SCAN_EXT:
                continue
            try:
                with open(os.path.join(dirpath, fn), encoding="utf-8") as fh:
                    chars |= set(fh.read())
            except (UnicodeDecodeError, OSError):
                pass
    return chars


def gb2312_level1() -> set:
    """GB2312 一级汉字 3755 个（区位 0xB0A1–0xD7F9），用编码反推，无需外部词表。"""
    out = set()
    for high in range(0xB0, 0xD8):
        for low in range(0xA1, 0xFF):
            try:
                out.add(bytes([high, low]).decode("gb2312"))
            except UnicodeDecodeError:
                pass
    return out


def base_symbols() -> set:
    chars = {chr(c) for c in range(0x20, 0x7F)}          # ASCII 可见字符
    chars |= {chr(c) for c in range(0x3000, 0x3040)}     # 中文标点
    chars |= {chr(c) for c in range(0xFF00, 0xFF61)}     # 全角字符
    chars |= set("¥€·—…“”‘’℃✕✦♡⏰🎁☕→←↑↓★☆№")
    return chars


def main() -> None:
    if not os.path.exists(SRC):
        sys.exit(f"找不到源字体：{SRC}\n请先下载 LXGW WenKai v1.522 放到该路径。")

    chars = repo_chars() | gb2312_level1() | base_symbols()
    chars = {c for c in chars if c.strip()}  # 去掉空白字符

    opts = subset.Options()
    opts.flavor = "woff"
    opts.desubroutinize = True
    opts.layout_features = ["*"]
    opts.notdef_outline = True
    opts.recalc_bounds = False
    opts.drop_tables += ["DSIG"]

    font = subset.load_font(SRC, opts)
    sub = subset.Subsetter(options=opts)
    sub.populate(text="".join(sorted(chars)))
    sub.subset(font)
    subset.save_font(font, OUT, opts)
    font.close()

    src_mb = os.path.getsize(SRC) / 1048576
    out_mb = os.path.getsize(OUT) / 1048576
    print(f"保留字形 : {len(chars)}")
    print(f"源字体   : {src_mb:.2f} MB")
    print(f"子集输出 : {out_mb:.2f} MB  ({out_mb / src_mb * 100:.1f}%)")
    print(f"已写入   : {OUT}")


if __name__ == "__main__":
    main()
