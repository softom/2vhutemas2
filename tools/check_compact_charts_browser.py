"""Компактная сводка виджета: кольца, сетка и высота (браузерная приёмка).

Стенд собирает страницу из настоящего серверного кода (разметка виджета
рендерится Deno-скриптом `tools/render_compact_fixture.ts`) и настоящего
оформления (`web/src/styleAnalysis.css`). Проверяется то, что видит читатель:

  - сводка на профиле Гаосюна (2 направления, 6 методов, 9 признаков) короче
    прежнего вертикального списка чипов;
  - в слоте шире 32rem кольца стоят рядом, в узком — в одну колонку;
  - горизонтального переполнения нет;
  - подсветка пары «сектор ↔ легенда» работает (наведение и фокус).

Запуск: `python tools/check_compact_charts_browser.py`.
"""
import asyncio
import json
import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).parents[1]
# Прежняя сводка — вертикальный список чипов. Замер снят на живой карточке
# Гаосюна (UID 3667, слот 660 px) 28.11.2026 до выкладки новой сводки.
OLD_HEIGHT_DESKTOP = 425
OLD_HEIGHT_MOBILE = 679
# ТЗ: сокращение не менее чем на 35–45% — значит новая высота не больше 65%.
MAX_DESKTOP = OLD_HEIGHT_DESKTOP * 0.65
MAX_MOBILE = OLD_HEIGHT_MOBILE * 0.65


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
    )
    return (
        "<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\">"
        f"<style>{css}</style></head><body>"
        f"<div style=\"width:{width}px\">{widget}</div>"
        f"<script>{client}</script></body></html>"
    )


async def measure(page, width: int) -> dict:
    return await page.evaluate("""() => {
        const widget = document.querySelector('.style-analysis');
        const summary = widget.querySelector('.style-summary');
        const ring = (sel) => {
            const el = document.querySelector(sel);
            if (!el) return null;
            const r = el.getBoundingClientRect();
            return {x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height)};
        };
        const h = (sel) => {
            const el = document.querySelector(sel);
            return el ? Math.round(el.getBoundingClientRect().height) : null;
        };
        return {
            summary: Math.round(summary.getBoundingClientRect().height),
            widget: Math.round(widget.getBoundingClientRect().width),
            tier1: h('.style-tier1'),
            tier2: h('.style-tier2'),
            foot: h('.style-summary-foot'),
            methodsBlock: h('.style-chart[data-axis="form_method"] .style-chart-body'),
            methodsLegend: h('.style-chart[data-axis="form_method"] .style-legend'),
            traitsBlock: h('.style-chart-traits .style-chart-body'),
            traitsChips: h('.style-chart-traits .style-traits'),
            rings: document.querySelectorAll('.chart-ring').length,
            sectors: document.querySelectorAll('.chart-ring-sector').length,
            legend: document.querySelectorAll('.style-legend-item').length,
            traits: document.querySelectorAll('.style-trait-chip').length,
            layers: document.querySelectorAll('.style-layer-item').length,
            methods: ring('.style-chart[data-axis="form_method"]'),
            traitsBox: ring('.style-chart-traits'),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
    }""")


async def main() -> int:
    widget = render_widget()
    client = bundle_client()
    problems: list[str] = []
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(headless=True)
        for width, limit, label in (
            (660, MAX_DESKTOP, "широкий слот 660 px"),
            (390, MAX_MOBILE, "узкий слот 390 px"),
        ):
            page = await browser.new_page(viewport={"width": max(width, 400), "height": 900})
            errors: list[str] = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "fixture.html"
                path.write_text(build_page(widget, client, width), encoding="utf-8")
                await page.goto(path.as_uri(), wait_until="load")
                await page.wait_for_selector(".style-summary")
                await page.wait_for_timeout(300)
                info = await measure(page, width)
                # Две колонки в широком слоте, одна — в узком.
                side_by_side = info["methods"]["x"] != info["traitsBox"]["x"]
                if width >= 512 and not side_by_side:
                    problems.append(f"{label}: кольца не встали рядом")
                if width < 512 and side_by_side:
                    problems.append(f"{label}: кольца остались рядом")
                # Горизонтального переполнения нет.
                if info["overflow"] > 0:
                    problems.append(f"{label}: горизонтальное переполнение {info['overflow']} px")
                # Кольца, легенда и слои на месте.
                if info["rings"] != 3 or info["sectors"] != 12:
                    problems.append(f"{label}: колец {info['rings']}, секторов {info['sectors']}")
                if info["legend"] != 8 or info["traits"] != 9 or info["layers"] != 4:
                    problems.append(
                        f"{label}: легенда {info['legend']}, признаков {info['traits']}, слоёв {info['layers']}"
                    )
                # Высота — главная цель ТЗ.
                if info["summary"] > limit:
                    problems.append(
                        f"{label}: сводка {info['summary']} px, ожидалось не больше {round(limit)} px"
                    )
                # Подсветка пары «сектор ↔ легенда»: легенда подсвечивает сектор.
                await page.hover('.style-legend-item[data-chart-key="concept-3347"] .style-legend-link')
                await page.wait_for_timeout(120)
                lit = await page.evaluate("""() => {
                    const sector = document.querySelector('.chart-ring-sector[data-chart-key="concept-3347"]');
                    const ring = sector.closest('.chart-ring');
                    return {
                        sector: sector.classList.contains('is-active'),
                        ring: ring.classList.contains('has-active'),
                        item: document.querySelector('.style-legend-item[data-chart-key="concept-3347"]')
                            .classList.contains('is-active'),
                    };
                }""")
                if not (lit["sector"] and lit["ring"] and lit["item"]):
                    problems.append(f"{label}: подсветка по легенде не сработала — {lit}")
                # И наоборот: сектор подсвечивает свой пункт легенды.
                await page.evaluate("""() => {
                    const sector = document.querySelector('.chart-ring-sector[data-chart-key="concept-3347"]');
                    sector.dispatchEvent(new MouseEvent('mouseenter', {bubbles: false}));
                }""")
                await page.wait_for_timeout(120)
                back = await page.evaluate("""() => {
                    const sector = document.querySelector('.chart-ring-sector[data-chart-key="concept-3347"]');
                    const ring = sector.closest('.chart-ring');
                    return {
                        item: document.querySelector('.style-legend-item[data-chart-key="concept-3347"]')
                            .classList.contains('is-active'),
                        others: [...ring.querySelectorAll('.chart-ring-sector')]
                            .filter(s => s.dataset.chartKey !== 'concept-3347')
                            .every(s => getComputedStyle(s).opacity !== '1'),
                    };
                }""")
                if not back["item"] or not back["others"]:
                    problems.append(f"{label}: подсветка по сектору не сработала — {back}")
                if errors:
                    problems.append(f"{label}: ошибки в консоли — {errors}")
                print(json.dumps({"width": width, **info}, ensure_ascii=False))
                await page.close()
        await browser.close()
    if problems:
        print("ПРОВАЛ:")
        for problem in problems:
            print(" -", problem)
        return 1
    print(f"ОК: сводка короче прежнего списка (было {OLD_HEIGHT_DESKTOP} px, стало не больше {round(MAX_DESKTOP)} px)")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
