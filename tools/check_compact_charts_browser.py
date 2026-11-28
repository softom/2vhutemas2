"""Компактная сводка виджета: радар, сетка и высота (браузерная приёмка).

Стенд собирает страницу из настоящего серверного кода (разметка виджета
рендерится Deno-скриптом `tools/render_compact_fixture.ts`) и настоящего
оформления (`web/src/styleAnalysis.css`, `web/src/widgetChrome.css`). Проверяется
то, что видит читатель:

  - радар — основная схема по умолчанию, кольца переключаются и обратно;
  - подписи стоят у вершин лепестков: справа в правой половине диаграммы,
    слева в левой, а сама диаграмма — по центру ячейки;
  - сводка на профиле Гаосюна (2 направления, 6 методов, 9 признаков) укладывается
    в планку высоты;
  - ярус 2 — двумя рядами (методы над признаками), в каждом ряду диаграмма
    слева, список справа; названия не обрезаются никогда;
  - горизонтального переполнения нет;
  - подсветка пары «сектор ↔ легенда» работает (наведение и фокус);
  - переключатель профиля в заголовке раскрывает и свертывает профиль, а сам
    виджет при этом не сворачивается.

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
# Решение пользователя 28.11.2026: названия не обрезаются, высота экономится
# компоновкой. Решение 29.11.2026: радар — основная схема, поэтому планка
# смещена на радарную раскладку (диаграмма слева, текст сплошным потоком):
# 558 px на слоте 660 px и 475 px на слоте 390 px. Кольцевой вариант (306 и
# 443 px) остаётся нижней границей «худшего случая» по высоте.
MAX_DESKTOP = 600
MAX_MOBILE = 520
# После правки 28.11.2026 направление — список плашек: колец два (методы и
# признаки), секторов 6 + 4, пунктов легенды 6. Слои признаков — все пять
# физических слоёв реестра, включая пустые (решение пользователя 29.11.2026:
# категории с нулём не прячем).
EXPECT_RINGS = 2
EXPECT_RADARS = 2
EXPECT_SECTORS = 10
EXPECT_LEGEND = 6
EXPECT_TRAITS = 9
EXPECT_LAYERS = 5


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
        # Глобальное правило сайта: без него раскладка стенда отличается от
        # боевой (ширина блоков считается по-разному).
        + "*{box-sizing:border-box}"
        + root_variables()
        + "\n"
        + (ROOT / "web/src/styleAnalysis.css").read_text(encoding="utf-8")
        + "\n"
        + (ROOT / "web/src/widgetChrome.css").read_text(encoding="utf-8")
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
        const toggle = document.querySelector('[data-widget-profile-toggle]');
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
            tier1: h('.style-tier1'),
            tier2: h('.style-tier2'),
            foot: h('.style-summary-foot'),
            methodsBlock: h('.style-chart[data-axis="form_method"] .style-chart-body'),
            methodsLegend: h('.style-chart[data-axis="form_method"] .style-legend'),
            traitsBlock: h('.style-chart-traits .style-chart-body'),
            traitsChips: h('.style-chart-traits .style-traits'),
            rings: document.querySelectorAll('.chart-ring').length,
            radars: document.querySelectorAll('.chart-radar').length,
            radarDots: document.querySelectorAll('.chart-radar-dot').length,
            radarLabels: document.querySelectorAll('.chart-radar-label').length,
            traitAxes: document.querySelectorAll('.chart-radar-dot[data-chart-key^="layer-"]').length,
            emptyLayers: [...document.querySelectorAll('.style-layer-item')].filter((li) =>
                li.querySelector('.style-layer-count')?.textContent.trim() === '0').length,
            labelSpots: [...document.querySelectorAll('.chart-radar-label')].map((g) => {
                const text = g.querySelector('text');
                const dot = document.querySelector(
                    '.chart-radar-dot[data-chart-key="' + CSS.escape(g.dataset.chartKey) + '"]');
                if (!text || !dot) return null;
                return {
                    key: g.dataset.chartKey,
                    value: text.textContent,
                    anchor: text.getAttribute('text-anchor'),
                    lx: Number(text.getAttribute('x')),
                    ly: Number(text.getAttribute('y')),
                    dx: Number(dot.getAttribute('cx')),
                    dy: Number(dot.getAttribute('cy')),
                };
            }).filter(Boolean),
            radarCentered: (() => {
                const figure = document.querySelector('.style-chart-figure');
                const radar = figure?.querySelector('.chart-radar');
                if (!figure || !radar) return null;
                const f = figure.getBoundingClientRect();
                const r = radar.getBoundingClientRect();
                return Math.round(Math.abs((r.left + r.width / 2) - (f.left + f.width / 2)));
            })(),
            sectors: document.querySelectorAll('.chart-ring-sector').length,
            visibleFigure: (() => {
                const figure = document.querySelector('.style-chart-figure');
                if (!figure) return '';
                return figure.querySelector('.chart-radar') &&
                    getComputedStyle(figure.querySelector('.chart-radar')).display !== 'none'
                    ? 'radar'
                    : 'ring';
            })(),
            switches: document.querySelectorAll('.style-chart-choice').length,
            legend: document.querySelectorAll('.style-legend-item').length,
            traits: document.querySelectorAll('.style-trait-chip').length,
            layers: document.querySelectorAll('.style-layer-item').length,
            plates: document.querySelectorAll('.style-plate').length,
            names: names.length,
            clipped: clipped,
            ellipsis: ellipsis,
            methods: ring('.style-chart[data-axis="form_method"]'),
            traitsBox: ring('.style-chart-traits'),
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            toggleVisible: Boolean(toggle) && getComputedStyle(toggle).display !== 'none',
            toggleExpanded: toggle?.getAttribute('aria-expanded') ?? null,
            nativeSummaryHidden: Boolean(document.querySelector('[data-widget-profile] > summary[hidden]')),
        };
    }""")


async def check_toggle(page, label: str) -> list[str]:
    """Переключатель в заголовке: раскрывает профиль, виджет не сворачивает."""
    problems: list[str] = []
    await page.click("[data-widget-profile-toggle]")
    await page.wait_for_timeout(150)
    opened = await page.evaluate("""() => {
        const toggle = document.querySelector('[data-widget-profile-toggle]');
        const profile = document.querySelector('[data-widget-profile]');
        const summary = document.querySelector('.style-summary');
        const root = document.querySelector('.style-analysis');
        return {
            profileOpen: profile?.open ?? false,
            expanded: toggle?.getAttribute('aria-expanded') ?? null,
            openClass: toggle?.classList.contains('is-open') ?? false,
            summaryHidden: getComputedStyle(summary).display === 'none',
            rootOpen: root?.open ?? false,
            label: toggle?.getAttribute('aria-label') ?? '',
        };
    }""")
    if not opened["profileOpen"]:
        problems.append(f"{label}: переключатель не раскрыл профиль — {opened}")
    if opened["expanded"] != "true" or not opened["openClass"]:
        problems.append(f"{label}: состояние кнопки не обновилось — {opened}")
    if not opened["summaryHidden"]:
        problems.append(f"{label}: сводка не уступила место профилю — {opened}")
    if not opened["rootOpen"]:
        problems.append(f"{label}: виджет свернулся вместе с профилем — {opened}")
    if "Свернуть" not in opened["label"]:
        problems.append(f"{label}: подпись кнопки не сменилась — {opened}")
    await page.click("[data-widget-profile-toggle]")
    await page.wait_for_timeout(150)
    closed = await page.evaluate("""() => {
        const toggle = document.querySelector('[data-widget-profile-toggle]');
        const profile = document.querySelector('[data-widget-profile]');
        const summary = document.querySelector('.style-summary');
        return {
            profileOpen: profile?.open ?? false,
            expanded: toggle?.getAttribute('aria-expanded') ?? null,
            summaryHidden: getComputedStyle(summary).display === 'none',
        };
    }""")
    if closed["profileOpen"] or closed["expanded"] != "false":
        problems.append(f"{label}: профиль не свернулся — {closed}")
    if closed["summaryHidden"]:
        problems.append(f"{label}: сводка не вернулась — {closed}")
    return problems


async def check_chart_switch(page, label: str) -> list[str]:
    """Переключатель вида схемы: радар показывается по клику, кольцо — обратно."""
    problems: list[str] = []
    await page.click('.style-chart-choice[data-style-chart="radar"] + label')
    await page.wait_for_timeout(200)
    radar = await page.evaluate("""() => {
        const figure = document.querySelector('.style-chart-figure');
        const radarEl = figure?.querySelector('.chart-radar');
        const ringEl = figure?.querySelector('.chart-ring');
        return {
            checked: document.querySelector('.style-chart-choice[data-style-chart="radar"]')?.checked ?? false,
            radar: radarEl ? getComputedStyle(radarEl).display !== 'none' : false,
            ring: ringEl ? getComputedStyle(ringEl).display !== 'none' : false,
        };
    }""")
    if not (radar["checked"] and radar["radar"] and not radar["ring"]):
        problems.append(f"{label}: переключение на радар не сработало — {radar}")
    await page.click('.style-chart-choice[data-style-chart="rings"] + label')
    await page.wait_for_timeout(200)
    back = await page.evaluate("""() => {
        const figure = document.querySelector('.style-chart-figure');
        const radarEl = figure?.querySelector('.chart-radar');
        const ringEl = figure?.querySelector('.chart-ring');
        return {
            radar: radarEl ? getComputedStyle(radarEl).display !== 'none' : false,
            ring: ringEl ? getComputedStyle(ringEl).display !== 'none' : false,
        };
    }""")
    if back["radar"] or not back["ring"]:
        problems.append(f"{label}: переключение обратно на кольца не сработало — {back}")
    return problems


async def check_without_client(browser, widget: str, label: str) -> list[str]:
    """Без клиента: переключателя нет, профиль открывается родной подписью."""
    problems: list[str] = []
    page = await browser.new_page(viewport={"width": 660, "height": 900})
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "fixture.html"
        path.write_text(build_page(widget, "", 660), encoding="utf-8")
        await page.goto(path.as_uri(), wait_until="load")
        await page.wait_for_selector(".style-summary")
        info = await page.evaluate("""() => {
            const toggle = document.querySelector('[data-widget-profile-toggle]');
            const native = document.querySelector('[data-widget-profile] > summary');
            const profile = document.querySelector('[data-widget-profile]');
            return {
                toggleHidden: Boolean(toggle) && getComputedStyle(toggle).display === 'none',
                nativeVisible: Boolean(native) && getComputedStyle(native).display !== 'none',
                rings: document.querySelectorAll('.chart-ring').length,
                radars: document.querySelectorAll('.chart-radar').length,
                sectors: document.querySelectorAll('.chart-ring-sector').length,
                titles: document.querySelectorAll('.chart-ring-sector title').length,
                links: document.querySelectorAll('.style-analysis a').length,
                profileOpen: profile?.open ?? false,
            };
        }""")
        if not info["toggleHidden"]:
            problems.append(f"{label}: переключатель виден без клиента")
        if not info["nativeVisible"]:
            problems.append(f"{label}: родная подпись профиля скрыта без клиента")
        if info["rings"] != EXPECT_RINGS or info["sectors"] != EXPECT_SECTORS:
            problems.append(f"{label}: без клиента колец {info['rings']}, секторов {info['sectors']}")
        if info["radars"] != EXPECT_RADARS:
            problems.append(f"{label}: без клиента радаров {info['radars']}")
        if info["titles"] != EXPECT_SECTORS:
            problems.append(f"{label}: без клиента у секторов нет подписей — {info['titles']}")
        # Схема переключается и без клиента: состояние держит сам CSS. По
        # умолчанию — радар (решение пользователя 29.11.2026).
        await page.click('.style-chart-choice[data-style-chart="rings"] + label')
        await page.wait_for_timeout(150)
        switched = await page.evaluate("""() => {
            const figure = document.querySelector('.style-chart-figure');
            const radarEl = figure?.querySelector('.chart-radar');
            const ringEl = figure?.querySelector('.chart-ring');
            return {
                radar: radarEl ? getComputedStyle(radarEl).display !== 'none' : false,
                ring: ringEl ? getComputedStyle(ringEl).display !== 'none' : false,
            };
        }""")
        if switched["radar"] or not switched["ring"]:
            problems.append(f"{label}: без клиента схема не переключается — {switched}")
        await page.click('.style-chart-choice[data-style-chart="radar"] + label')
        await page.wait_for_timeout(150)
        back = await page.evaluate("""() => {
            const figure = document.querySelector('.style-chart-figure');
            const radarEl = figure?.querySelector('.chart-radar');
            const ringEl = figure?.querySelector('.chart-ring');
            return {
                radar: radarEl ? getComputedStyle(radarEl).display !== 'none' : false,
                ring: ringEl ? getComputedStyle(ringEl).display !== 'none' : false,
            };
        }""")
        if not back["radar"] or back["ring"]:
            problems.append(f"{label}: без клиента радар не вернулся — {back}")
        # Родная подпись раскрывает профиль — без клиента это единственный путь.
        await page.click("[data-widget-profile] > summary")
        await page.wait_for_timeout(150)
        opened = await page.evaluate("""() => ({
            profileOpen: document.querySelector('[data-widget-profile]')?.open ?? false,
            summaryHidden: getComputedStyle(document.querySelector('.style-summary')).display === 'none',
        })""")
        if not opened["profileOpen"] or not opened["summaryHidden"]:
            problems.append(f"{label}: без клиента профиль не раскрывается — {opened}")
        print(json.dumps({"nojs": True, **info}, ensure_ascii=False))
        await page.close()
    return problems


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
                # Ярус 2 — двумя рядами: методы над признаками, в одной колонке,
                # диаграмма каждого ряда — слева от своего списка.
                stacked = (info["methods"]["x"] == info["traitsBox"]["x"] and
                           info["methods"]["y"] < info["traitsBox"]["y"])
                if not stacked:
                    problems.append(
                        f"{label}: ярус 2 не столбиком — методы {info['methods']}, "
                        f"признаки {info['traitsBox']}"
                    )
                # Горизонтального переполнения нет.
                if info["overflow"] > 0:
                    problems.append(f"{label}: горизонтальное переполнение {info['overflow']} px")
                # Названия понятий не обрезаются: решения пользователя 28.11.2026.
                if info["clipped"] or info["ellipsis"]:
                    problems.append(
                        f"{label}: названия обрезаны ({info['clipped']} обрезано, "
                        f"{info['ellipsis']} с многоточием)"
                    )
                # Кольца, легенда и слои на месте; направление — плашками.
                if info["rings"] != EXPECT_RINGS or info["sectors"] != EXPECT_SECTORS:
                    problems.append(f"{label}: колец {info['rings']}, секторов {info['sectors']}")
                # Обе схемы в разметке, переключатель — два радио с пиктограммами.
                if info["radars"] != EXPECT_RADARS:
                    problems.append(f"{label}: радаров {info['radars']}")
                if info["switches"] != 2:
                    problems.append(f"{label}: переключателей схемы {info['switches']}")
                if info["visibleFigure"] != "radar":
                    problems.append(
                        f"{label}: по умолчанию видна не радарная схема — {info['visibleFigure']}"
                    )
                # Подписи у вершин лепестков: столько же, сколько точек, и каждая
                # стоит у своей вершины — справа в правой половине, слева в левой
                # (решение пользователя 29.11.2026).
                if info["radarLabels"] != info["radarDots"]:
                    problems.append(
                        f"{label}: подписей у вершин {info['radarLabels']}, точек {info['radarDots']}"
                    )
                for spot in info["labelSpots"]:
                    distance = ((spot["lx"] - spot["dx"]) ** 2 + (spot["ly"] - spot["dy"]) ** 2) ** 0.5
                    if spot["dx"] == 50 and spot["dy"] == 50:
                        # Нулевая ось: вершина в центре, подпись отодвинута по
                        # лучу, иначе нули слиплись бы в одну точку.
                        if distance < 8:
                            problems.append(
                                f"{label}: подпись нулевой оси у самого центра — {distance:.1f}"
                            )
                    elif distance > 6:
                        problems.append(
                            f"{label}: подпись {spot['value']} не у вершины — {distance:.1f}"
                        )
                    if spot["anchor"] == "start" and spot["lx"] <= spot["dx"]:
                        problems.append(f"{label}: подпись {spot['value']} справа не справа")
                    if spot["anchor"] == "end" and spot["lx"] >= spot["dx"]:
                        problems.append(f"{label}: подпись {spot['value']} слева не слева")
                # Диаграмма стоит по центру ячейки.
                if info["radarCentered"] is None or info["radarCentered"] > 1:
                    problems.append(
                        f"{label}: радар не по центру ячейки — {info['radarCentered']}"
                    )
                # Пустые слои не прячем: радар признаков держит все слои
                # реестра, иначе он сходится к одной оси и ломается.
                if info["traitAxes"] < EXPECT_LAYERS:
                    problems.append(
                        f"{label}: осей признаков {info['traitAxes']}, ожидалось {EXPECT_LAYERS}"
                    )
                if info["emptyLayers"] < 1:
                    problems.append(f"{label}: пустые слои не показаны")
                if info["legend"] != EXPECT_LEGEND or info["traits"] != EXPECT_TRAITS or info["layers"] != EXPECT_LAYERS:
                    problems.append(
                        f"{label}: легенда {info['legend']}, признаков {info['traits']}, слоёв {info['layers']}"
                    )
                if info["plates"] != 2:
                    problems.append(f"{label}: плашек направления {info['plates']}")
                # Переключатель в заголовке виден клиенту, родная подпись скрыта.
                if not info["toggleVisible"]:
                    problems.append(f"{label}: переключатель в заголовке не виден")
                if not info["nativeSummaryHidden"]:
                    problems.append(f"{label}: родная подпись профиля не скрыта")
                # Высота — главная цель ТЗ.
                if info["summary"] > limit:
                    problems.append(
                        f"{label}: сводка {info['summary']} px, ожидалось не больше {round(limit)} px"
                    )
                # Переключатель профиля: раскрывает и свертывает.
                problems.extend(await check_toggle(page, label))
                # Переключатель вида схемы: радар и обратно кольца.
                problems.extend(await check_chart_switch(page, label))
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
        problems.extend(await check_without_client(browser, widget, "без клиента"))
        await browser.close()
    if problems:
        print("ПРОВАЛ:")
        for problem in problems:
            print(" -", problem)
        return 1
    print(
        f"ОК: радарная раскладка в плане ({round(MAX_DESKTOP)} и {round(MAX_MOBILE)} px); "
        f"прежний вертикальный список — {OLD_HEIGHT_DESKTOP} и {OLD_HEIGHT_MOBILE} px"
    )
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
