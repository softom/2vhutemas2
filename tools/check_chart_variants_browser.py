"""Сравнение двух схем сводки: кольцевые секторы и радарная.

Виджет приносит обе схемы сразу и переключает их без клиента (состояние
радиопереключателя, CSS `:has()`). Стенд отвечает на два вопроса: как каждая
схема выглядит читателю и сколько места она занимает. Снимки складываются в
`repo/.cache/`.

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
MODES = (
    ("rings", "Схема А — кольцевые секторы"),
    ("radar", "Схема Б — радарная"),
)


def root_variables() -> str:
    css = (ROOT / "web/src/styles.css").read_text(encoding="utf-8")
    match = re.search(r":root\s*\{([^}]*)\}", css)
    if not match:
        raise SystemExit("В styles.css нет блока :root")
    return f":root{{{match.group(1)}}}"


def render_widget() -> str:
    result = subprocess.run(
        ["deno", "run", "--allow-env", "tools/render_compact_fixture.ts"],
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


def build_page(widget: str, client: str, width: int) -> str:
    css = (
        "body{margin:0}"
        + root_variables()
        + "\n"
        + (ROOT / "web/src/styleAnalysis.css").read_text(encoding="utf-8")
        + "\n"
        + (ROOT / "web/src/widgetChrome.css").read_text(encoding="utf-8")
    )
    return (
        "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\">"
        f"<style>{css}\n"
        # Глобальное правило сайта: без него раскладка стенда отличается от
        # боевой (ширина блоков считается по-разному).
        "*{box-sizing:border-box}\n"
        ".slot{max-width:100%}\n"
        "</style></head><body>"
        f"<div class=\"slot\" style=\"width:{width}px\">{widget}</div>"
        f"<script>{client}</script></body></html>"
    )


async def measure(page) -> dict:
    return await page.evaluate("""() => {
        const widget = document.querySelector('.style-analysis');
        const summary = widget.querySelector('.style-summary');
        const figure = widget.querySelector('.style-chart-figure');
        const radarEl = figure?.querySelector('.chart-radar');
        const ringEl = figure?.querySelector('.chart-ring');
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
            figure: Math.round(figure.getBoundingClientRect().width),
            visible: radarEl && getComputedStyle(radarEl).display !== 'none' ? 'radar' : 'ring',
            rings: widget.querySelectorAll('.chart-ring').length,
            radars: widget.querySelectorAll('.chart-radar').length,
            axes: widget.querySelectorAll('.chart-radar-dot').length,
            labels: widget.querySelectorAll('.chart-radar-label').length,
            legend: widget.querySelectorAll('.style-legend-item').length,
            plates: widget.querySelectorAll('.style-plate').length,
            chips: widget.querySelectorAll('.style-trait-chip').length,
            names: names.length,
            clipped: clipped,
            ellipsis: ellipsis,
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
    }""")


async def main() -> int:
    CACHE.mkdir(parents=True, exist_ok=True)
    client = bundle_client()
    rendered = render_widget()
    problems: list[str] = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        for width in SLOTS:
            page = await browser.new_page(viewport={"width": 1500, "height": 1200})
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "compare.html"
                path.write_text(build_page(rendered, client, width), encoding="utf-8")
                await page.goto(path.as_uri(), wait_until="load")
                await page.wait_for_selector(".style-summary")
                await page.wait_for_timeout(400)
                for mode, title in MODES:
                    await page.click(f'.style-chart-choice[data-style-chart="{mode}"] + label')
                    await page.wait_for_timeout(250)
                    info = await measure(page)
                    print(json.dumps({"схема": mode, "слот": width, **info}, ensure_ascii=False))
                    if info["overflow"] > 0:
                        problems.append(f"{mode} @ {width}: переполнение {info['overflow']} px")
                    if info["clipped"] or info["ellipsis"]:
                        problems.append(
                            f"{mode} @ {width}: названия обрезаны ({info['clipped']} обрезано, "
                            f"{info['ellipsis']} с многоточием)")
                    if info["visible"] != ("radar" if mode == "radar" else "ring"):
                        problems.append(f"{mode} @ {width}: видна схема {info['visible']}")
                    if mode == "radar" and (info["radars"] != 2 or info["axes"] < 8):
                        problems.append(f"{mode} @ {width}: радаров {info['radars']}, осей {info['axes']}")
                    # Подписи у вершин лепестков: столько же, сколько точек.
                    if mode == "radar" and info["labels"] != info["axes"]:
                        problems.append(
                            f"{mode} @ {width}: подписей у вершин {info['labels']}, осей {info['axes']}"
                        )
                    if mode == "rings" and info["rings"] != 2:
                        problems.append(f"{mode} @ {width}: колец {info['rings']}")
                    suffix = "" if width == 660 else f"-{width}"
                    await page.locator(".style-analysis").screenshot(
                        path=str(CACHE / f"variant-{mode}{suffix}.png"))
                suffix = "" if width == 660 else f"-{width}"
                await page.screenshot(path=str(CACHE / f"variants-compare{suffix}.png"), full_page=True)
                if errors:
                    problems.append(f"{width}: ошибки в консоли — {errors[:3]}")
                await page.close()
        await browser.close()
    if problems:
        print("ПРОВАЛ:")
        for problem in problems:
            print(" -", problem)
        return 1
    print("ОК: обе схемы измерены и переключаются")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
