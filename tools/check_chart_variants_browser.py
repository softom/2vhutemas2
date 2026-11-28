"""Сравнение двух вариантов сводки: кольца и радарные схемы.

Оба варианта собираются из одного и того же кода виджета и настоящего
оформления; отличается только вид диаграммы. Данные — профиль Гаосюна
(UID 3667: 2 направления, 6 методов, 9 признаков).

Стенд отвечает на два вопроса: как каждый вариант выглядит читателю и сколько
места он занимает. Снимки складываются в `repo/.cache/`.

Запуск: `python tools/check_chart_variants_browser.py`
"""
import asyncio
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).parents[1]
CACHE = ROOT / ".cache"
SLOTS = (660, 390)
VARIANTS = (
    ("rings", "Вариант А — кольцевые секторы"),
    ("radar", "Вариант Б — радарные схемы, доля от 100% оси"),
    ("radar-leader", "Вариант В — радарные схемы, доля от лидера оси"),
)


def root_variables() -> str:
    css = (ROOT / "web/src/styles.css").read_text(encoding="utf-8")
    match = re.search(r":root\s*\{([^}]*)\}", css)
    if not match:
        raise SystemExit("В styles.css нет блока :root")
    return f":root{{{match.group(1)}}}"


def render_widget(style: str) -> str:
    result = subprocess.run(
        ["deno", "run", "--allow-env", "tools/render_compact_fixture.ts", style],
        cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=True,
    )
    return result.stdout


def bundle_client() -> str:
    """Клиент виджета собирается esbuild: подсветку проверяет настоящий код."""
    entry = ROOT / "tools/_fixture_client.ts"
    entry.write_text(
        'import { mountStyleAnalysis } from "../web/src/styleAnalysis.ts";\n'
        'import { mountWidgetChrome } from "../web/src/widgetChrome.ts";\n'
        "mountWidgetChrome();\n"
        "mountStyleAnalysis();\n",
        encoding="utf-8",
    )
    out = subprocess.run(
        [
            "node", "node_modules/esbuild/bin/esbuild", str(entry),
            "--bundle", "--format=iife", "--platform=browser",
            "--define:import.meta.env.VITE_SUPABASE_URL=\"http://127.0.0.1:54321\"",
            "--define:import.meta.env.VITE_SUPABASE_ANON_KEY=\"fixture\"",
            "--define:import.meta.env.VITE_API_BASE=\"/api/v1\"",
        ],
        cwd=ROOT / "web", capture_output=True, text=True, encoding="utf-8", check=True,
    )
    entry.unlink(missing_ok=True)
    return out.stdout


def build_page(widgets: list[tuple[str, str]], client: str, width: int) -> str:
    css = (
        "body{margin:0}"
        + root_variables()
        + "\n"
        + (ROOT / "web/src/styleAnalysis.css").read_text(encoding="utf-8")
        + "\n"
        + (ROOT / "web/src/widgetChrome.css").read_text(encoding="utf-8")
    )
    blocks = "".join(
        f"<section class=\"variant\"><h2>{title}</h2>"
        f"<div class=\"slot\" style=\"width:{width}px\">{markup}</div></section>"
        for title, markup in widgets
    )
    return (
        "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\">"
        f"<style>{css}\n"
        ".variant{margin:0 0 24px}\n"
        ".variant h2{font:600 15px/1.3 sans-serif;margin:0 0 8px;color:#231F1C}\n"
        ".slot{max-width:100%}\n"
        "</style></head><body>"
        f"{blocks}"
        f"<script>{client}</script></body></html>"
    )


async def measure(page, index: int = 0) -> dict:
    return await page.evaluate("""(index) => {
        const widget = document.querySelectorAll('.style-analysis')[index];
        const summary = widget.querySelector('.style-summary');
        const chart = widget.querySelector('.chart-ring, .chart-radar');
        const names = [...widget.querySelectorAll(
            '.style-legend-link, .style-trait-link, .style-plate-link')];
        const box = widget.getBoundingClientRect();
        const clipped = names.filter((el) => {
            const rects = el.getClientRects();
            if (!rects.length) return false;
            const last = rects[rects.length - 1];
            return last.right > box.right + 1 || last.left < box.left - 1;
        }).length;
        const ellipsis = names.filter((el) =>
            getComputedStyle(el).textOverflow === 'ellipsis').length;
        return {
            summary: Math.round(summary.getBoundingClientRect().height),
            widget: Math.round(widget.getBoundingClientRect().width),
            chart: Math.round(chart?.getBoundingClientRect().height ?? 0),
            rings: widget.querySelectorAll('.chart-ring').length,
            radars: widget.querySelectorAll('.chart-radar').length,
            axes: widget.querySelectorAll('.chart-radar-dot').length,
            badges: widget.querySelectorAll('.chart-radar-badge').length,
            legend: widget.querySelectorAll('.style-legend-item').length,
            plates: widget.querySelectorAll('.style-plate').length,
            chips: widget.querySelectorAll('.style-trait-chip').length,
            names: names.length,
            clipped: clipped,
            ellipsis: ellipsis,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
    }""", index)


async def main() -> int:
    CACHE.mkdir(parents=True, exist_ok=True)
    client = bundle_client()
    rendered = {style: render_widget(style) for style, _ in VARIANTS}
    problems: list[str] = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        for width in SLOTS:
            page = await browser.new_page(viewport={"width": 1500, "height": 1200})
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "compare.html"
                path.write_text(
                    build_page([(title, rendered[style]) for style, title in VARIANTS], client, width),
                    encoding="utf-8",
                )
                await page.goto(path.as_uri(), wait_until="load")
                await page.wait_for_selector(".style-summary")
                await page.wait_for_timeout(400)
                for index, (style, title) in enumerate(VARIANTS):
                    info = await measure(page, index)
                    print(json.dumps({"вариант": style, "слот": width, **info}, ensure_ascii=False))
                    if info["overflow"] > 0:
                        problems.append(f"{style} @ {width}: переполнение {info['overflow']} px")
                    if info["clipped"] or info["ellipsis"]:
                        problems.append(
                            f"{style} @ {width}: названия обрезаны ({info['clipped']} обрезано, "
                            f"{info['ellipsis']} с многоточием)")
                    if style == "rings":
                        if info["rings"] != 2:
                            problems.append(f"rings @ {width}: колец {info['rings']}")
                    else:
                        if info["radars"] != 2 or info["axes"] < 8:
                            problems.append(f"{style} @ {width}: радаров {info['radars']}, осей {info['axes']}")
                suffix = "" if width == 660 else f"-{width}"
                await page.screenshot(path=str(CACHE / f"variants-compare{suffix}.png"), full_page=True)
                for index, (style, title) in enumerate(VARIANTS):
                    widget = page.locator(".style-analysis").nth(index)
                    await widget.screenshot(path=str(CACHE / f"variant-{style}{suffix}.png"))
                if errors:
                    problems.append(f"{width}: ошибки в консоли — {errors[:3]}")
                await page.close()
        await browser.close()
    if problems:
        print("ПРОВАЛ:")
        for problem in problems:
            print(" -", problem)
        return 1
    print("ОК: оба варианта собраны и измерены")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
