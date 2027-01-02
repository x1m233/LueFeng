# -*- coding: utf-8 -*-
"""构建《掠锋 1.4 UI Demo — 混搭版》

规则（用户指定）：
  - 01 HUD / 04 结算 / 05 暂停·设置  → 沿用《原版基底》（legacy 模板 + 原版 src/ui/*.css）
  - 02 大厅（待机 / 匹配中 / 已找到对手）
  - 03 选人（5 英雄 + 胜场解锁）
  - 06 竖屏引导 + 首屏加载
    → 用《1.4 初版》掠锋1.4-UI设计Demo.html 的 DOM / CSS / 数据 / 说明文案

输出：../掠锋1.4-UI设计Demo-混搭版.html
"""
import json
import re
from pathlib import Path

import build_legacy_demo as legacy

HERE = Path(__file__).resolve().parent
DEMO = HERE.parent
REPO = legacy.REPO


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


def build_legacy_html() -> str:
    tpl = read(HERE / "legacy-demo.template.html")
    index_html = read(REPO / "index.html")
    m = re.search(r"<style>(.*?)</style>", index_html, re.S)
    assert m
    parts = ["/* ===== 原版 index.html 内联样式 ===== */", m.group(1)]
    for name in legacy.CSS_ORDER:
        parts.append(f"\n/* ===== 原版 src/ui/{name} ===== */\n" + read(REPO / "src" / "ui" / name))
    legacy_css = "\n".join(parts).replace(" and (pointer: coarse)", "")
    assert "</script" not in legacy_css.lower()

    hs_ts = read(REPO / "src" / "ui" / "heroSelect.ts")
    raw = dict(re.findall(r"'([a-z]+-[a-z0-9]+)':\s*IC\('([^']*)'\),", hs_ts))
    icons = {k: '<svg viewBox="0 0 48 48" aria-hidden="true">' + v + "</svg>" for k, v in raw.items()}
    assert len(icons) == 20
    out = tpl.replace("/*__LEGACY_CSS__*/", legacy_css)
    out = out.replace("/*__SKILL_ICONS__*/ {}", json.dumps(icons, ensure_ascii=False))
    return out


def main() -> None:
    v1 = read(DEMO / "掠锋1.4-UI设计Demo.html")

    # 1) 初版 CSS（首个 <style> 块）
    m = re.search(r"<style>(.*?)</style>", v1, re.S)
    assert m, "初版 style 未找到"
    v1_css = m.group(1)
    assert "</script" not in v1_css.lower(), "初版 CSS 中出现 </script>"

    # 2) 初版数据：HEROES / STAT_MAX / NOTES（lobby, hs, sys）
    mh = re.search(r"const HEROES = (\[[\s\S]*?\n\]);", v1)
    assert mh, "初版 HEROES 未找到"
    v1_heroes = mh.group(1)
    ms = re.search(r"const STAT_MAX = (\{[^}]*\});", v1)
    assert ms, "初版 STAT_MAX 未找到"
    v1_stat_max = ms.group(1)

    notes = {}
    for key in ("lobby", "hs", "sys"):
        mn = re.search(rf"\n  {key}: `([\s\S]*?)`(?:,\n\n|,?\n\}};)", v1)
        assert mn, f"初版 NOTES.{key} 未找到"
        notes[key] = mn.group(1)
        assert "`" not in notes[key] and "${" not in notes[key], f"NOTES.{key} 含需转义字符"

    data_js = (
        "var V1_HEROES = " + v1_heroes + ";\n"
        "  var V1_STAT_MAX = " + v1_stat_max + ";\n"
        "  var V1_NOTES = " + json.dumps(notes, ensure_ascii=False) + ";"
    )

    override = read(HERE / "hybrid-override.js").replace("/*__V1_DATA__*/", data_js)
    assert "</script" not in override.lower().replace("<\\/script>", ""), "override 脚本含未转义 </script>"

    # 3) 以原版基底成品为壳，替换标题/副标并插入初版 CSS 与追加脚本
    out = build_legacy_html()
    out = out.replace("<title>掠锋 1.4 UI Demo — 原版基底</title>", "<title>掠锋 1.4 UI Demo — 混搭版</title>")
    out = out.replace(
        "<small>原版基底 · v1.3 界面复用</small>",
        "<small>混搭版 · 大厅/HUD/结算/设置 = 原版 · 选人/竖屏加载 = 1.4 初版</small>",
    )
    marker = "<script>\n'use strict';"
    assert marker in out, "主脚本起点未找到"
    out = out.replace(
        marker,
        '<script type="text/plain" id="v1-css">' + v1_css + "</script>\n" + marker,
        1,
    )
    # 注意：主脚本字符串里有 '</body></html>'，必须替换文档末尾最后一个 </body>
    end = out.rfind("</body>")
    assert end > len(out) * 0.9, "文档末尾 </body> 未找到"
    out = out[:end] + "<script>\n" + override + "\n</script>\n" + out[end:]

    dst = DEMO / "掠锋1.4-UI设计Demo-混搭版.html"
    dst.write_text(out, encoding="utf-8")
    print(f"built {dst} ({dst.stat().st_size / 1024:.1f} KB), v1css={len(v1_css) / 1024:.1f} KB, notes={list(notes)}")


if __name__ == "__main__":
    main()
