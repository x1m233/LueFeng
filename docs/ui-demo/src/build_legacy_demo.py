# -*- coding: utf-8 -*-
"""构建《掠锋 1.4 UI Demo — 原版基底》

输入：
  - src/legacy-demo.template.html            评审壳层 + 各屏 DOM 生成逻辑（含两个占位符）
  - <repo>/index.html 的内联 <style>          原版主题变量 / 字体 / 加载页 / 竖屏横幅
  - <repo>/src/ui/*.css                      原版各界面样式（原样拼入，不改一值）
  - <repo>/src/ui/heroSelect.ts              原版 20 个技能矢量图标（SKILL_ICONS）
输出：
  - ../掠锋1.4-UI设计Demo-原版基底.html
"""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEMO = HERE.parent
REPO = DEMO.parents[2]  # docs/1.4/ui-demo -> repo root

CSS_ORDER = [
    "base.css",
    "overlay.css",
    "heroSelect.css",
    "result.css",
    "lobby.css",
    "settings.css",
    "matchHud.css",
    "pcenter.css",
    "unify.css",
    "training.css",
]


def read(p: Path) -> str:
    return p.read_text(encoding="utf-8")


def main() -> None:
    tpl = read(HERE / "legacy-demo.template.html")

    index_html = read(REPO / "index.html")
    m = re.search(r"<style>(.*?)</style>", index_html, re.S)
    assert m, "index.html 内联 <style> 未找到"
    inline_style = m.group(1)

    parts = ["/* ===== 原版 index.html 内联样式（主题变量 / 字体 / 加载页 / 竖屏横幅） ===== */", inline_style]
    for name in CSS_ORDER:
        p = REPO / "src" / "ui" / name
        assert p.exists(), f"缺少原版样式 {p}"
        parts.append(f"\n/* ===== 原版 src/ui/{name} ===== */\n" + read(p))
    legacy_css = "\n".join(parts)
    # 桌面浏览器预览时，把原版「(pointer: coarse)」的触屏条件去掉：
    # 视口尺寸 = 844×390（或竖屏 390×844）时直接命中手机横屏/竖屏规则，预览效果 = 手机实机观感。
    n_coarse = legacy_css.count(" and (pointer: coarse)")
    legacy_css = legacy_css.replace(" and (pointer: coarse)", "")
    assert "</script" not in legacy_css.lower(), "CSS 中意外出现 </script>"

    hs_ts = read(REPO / "src" / "ui" / "heroSelect.ts")
    raw = dict(re.findall(r"'([a-z]+-[a-z0-9]+)':\s*IC\('([^']*)'\),", hs_ts))
    icons = {k: '<svg viewBox="0 0 48 48" aria-hidden="true">' + v + "</svg>" for k, v in raw.items()}
    assert len(icons) == 20, f"技能图标数量应为 20，实际 {len(icons)}"

    out = tpl.replace("/*__LEGACY_CSS__*/", legacy_css)
    out = out.replace("/*__SKILL_ICONS__*/ {}", json.dumps(icons, ensure_ascii=False))
    dst = DEMO / "掠锋1.4-UI设计Demo-原版基底.html"
    dst.write_text(out, encoding="utf-8")
    print(f"built {dst} ({dst.stat().st_size / 1024:.1f} KB), css={len(legacy_css) / 1024:.1f} KB, icons={len(icons)}, coarse_rules={n_coarse}")


if __name__ == "__main__":
    main()
