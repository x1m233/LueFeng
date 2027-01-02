# -*- coding: utf-8 -*-
"""构建《掠锋 1.4 UI Demo — 无畏契约美术风》
数据（SKILL_ICONS 内联 SVG 去壳 / HEROES / STAT_MAX）取自 1.4 初版 demo，保证数值与技能图标一致。
输出：../掠锋1.4-UI设计Demo-无畏契约风.html
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEMO = HERE.parent
REPO = DEMO.parents[2]


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


def main() -> None:
    tpl = read(HERE / "valorant-demo.template.html")
    v1 = read(DEMO / "掠锋1.4-UI设计Demo.html")

    mh = re.search(r"const HEROES = (\[[\s\S]*?\n\]);", v1)
    ms = re.search(r"const STAT_MAX = (\{[^}]*\});", v1)
    assert mh and ms, "初版 HEROES/STAT_MAX 未找到"
    heroes, stat_max = mh.group(1), ms.group(1)

    hs_ts = read(REPO / "src" / "ui" / "heroSelect.ts")
    raw = dict(re.findall(r"'([a-z]+-[a-z0-9]+)':\s*IC\('([^']*)'\),", hs_ts))
    icons = {k: '<svg viewBox="0 0 48 48" aria-hidden="true">' + v + "</svg>" for k, v in raw.items()}
    assert len(icons) == 20, f"技能图标应为 20，实际 {len(icons)}"

    data = (
        "var SKILL_ICONS = " + json.dumps(icons, ensure_ascii=False) + ";\n"
        "var HEROES = " + heroes + ";\n"
        "var STAT_MAX = " + stat_max + ";"
    )
    out = tpl.replace("/*__DATA__*/", data)
    dst = DEMO / "掠锋1.4-UI设计Demo-无畏契约风.html"
    dst.write_text(out, encoding="utf-8")
    print(f"built {dst} ({dst.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
