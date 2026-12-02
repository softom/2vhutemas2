"""Компактная сводка виджета: радар, сетка и высота (браузерная приёмка).

Стенд собирает страницу из настоящего серверного кода (разметка виджета
рендерится Deno-скриптом `tools/render_compact_fixture.ts`) и настоящего
оформления (`web/src/styleAnalysis.css`, `web/src/widgetChrome.css`). Проверяется
то, что видит читатель:

  - радар — основная схема по умолчанию, кольца переключаются и обратно;
  - подписи стоят в узлах радара: узел — у вершины своей оси на внешнем
    кольце, справа в правой половине диаграммы, слева в левой, а сама
    диаграмма смещена вправо (центр около 54% ширины слота);
  - узлы одного радара не наезжают друг на друга, заголовок оси стоит в
    левом верхнем углу секции;
  - сводка на профиле Гаосюна (2 направления, 6 методов, 9 признаков) укладывается
    в планку высоты;
  - ярус 2 — двумя рядами (методы над признаками); названия не обрезаются
    никогда, все признаки слоя показаны;
  - горизонтального переполнения нет;
  - подсветка пары «сектор ↔ легенда» работает (наведение и фокус);
  - переключатель профиля в заголовке раскрывает и свертывает профиль, а сам
    виджет при этом не сворачивается.

Запуск: `python tools/check_compact_charts_browser.py`.
"""
import asyncio
import http.server
import json
import os
import re
import socketserver
import subprocess
import sys
import tempfile
import threading
from pathlib import Path

from playwright.async_api import async_playwright

ROOT = Path(__file__).parents[1]
# Прежняя сводка — вертикальный список чипов. Замер снят на живой карточке
# Гаосюна (UID 3667, слот 660 px) 28.11.2026 до выкладки новой сводки.
OLD_HEIGHT_DESKTOP = 425
OLD_HEIGHT_MOBILE = 679
# Решение пользователя 28.11.2026: названия не обрезаются, высота экономится
# компоновкой. Решение 29.11.2026: радар — основная схема. Эталон 29.11.2026
# (позже): подписи стоят в узлах радара, поэтому блок стал шире, а список
# названий ушёл из раскладки — на широком слоте 571 px (было 558), на узком
# слот подписи уходят под диаграмму списком: 770 px (было 475). Планка —
# страховка от расползания, а не цель.
# Решение пользователя 02.12.2026: ось методов показывает все десять вершин
# реестра, а не только найденные в связях, — сводка стала выше на 36 px
# (широкий слот) и на 64 px (узкий): в рельсах подписи десяти вершин.
MAX_DESKTOP = 700
MAX_MOBILE = 900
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

# Ответ сервера на запрос подсказки — та же плашка свидетельств, что и в полном
# виде: связь, обоснование и источник. Список длинный: у понятия связи по всем
# слоям признаков, и плашка реально не помещается в окно. Это нужно стенду:
# короткая плашка не прокручивается сама, и проверка «колесо уходит странице»
# прошла бы и без удержания колеса.
HINT_HTML = (
    '<small class="witness-popup" role="tooltip">'
    + "".join(
        '<span class="hint-relation"><b>Наличие признака — Знаково-символический / '
        f"семиотический метод {index}</b>"
        "<span>Форма здания прямо порождена символическими образами океана и "
        "музыкальной нотации, что характерно для знаково-семиотического метода.</span>"
        '<span class="hint-evidence"><a href="/entities/source">Источник</a> · 1923 · фасад'
        "<span>«Внешняя стена состоит из множества шестиугольных структур, которые "
        "не только впечатляют визуально, но и символизируют концентрацию музыкальной "
        "энергии.»</span></span></span>"
        for index in range(1, 13)
    )
    + "</small>"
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
            '.style-legend-link, .style-trait-link, .style-plate-link, .style-radar-link')];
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
            nodes: document.querySelectorAll('.style-radar-node').length,
            nodeLinks: document.querySelectorAll('.style-radar-node .style-radar-link').length,
            traitAxes: document.querySelectorAll('.chart-radar-dot[data-chart-key^="layer-"]').length,
            emptyLayers: [...document.querySelectorAll('.style-layer-item')].filter((li) =>
                li.querySelector('.style-layer-count')?.textContent.trim() === '0').length,
            // Узлы: где стоит подпись и совпадает ли её якорь с вершиной оси.
            nodeSpots: [...document.querySelectorAll('.style-radar-node')].map((n) => {
                const cs = getComputedStyle(n);
                const stage = n.closest('.style-radar-stage');
                const sb = stage.getBoundingClientRect();
                const rb = stage.querySelector('.chart-radar').getBoundingClientRect();
                const dx = Number(n.style.getPropertyValue('--dx'));
                const dy = Number(n.style.getPropertyValue('--dy'));
                const b = n.getBoundingClientRect();
                // Строки текста подписи: наложение видно между строками, а не
                // между блоками (блок центральной подписи шире её текста).
                // Меряем текстовые узлы: Range по содержимому блока даёт ещё и
                // прямоугольник самого блока, а он шире текста и налезает на
                // подпись соседа без всякого наложения букв.
                const lines = [];
                for (const child of n.children) {
                    const walker = document.createTreeWalker(child, NodeFilter.SHOW_TEXT);
                    let text;
                    while ((text = walker.nextNode())) {
                        if (!text.textContent.trim()) continue;
                        const range = document.createRange();
                        range.selectNodeContents(text);
                        for (const rect of range.getClientRects()) {
                            if (!rect.width && !rect.height) continue;
                            lines.push([
                                Math.round(rect.left), Math.round(rect.top),
                                Math.round(rect.right), Math.round(rect.bottom),
                            ]);
                        }
                    }
                }
                return {
                    key: n.dataset.chartKey,
                    anchor: n.dataset.anchor,
                    valign: n.dataset.valign,
                    axis: n.closest('.style-chart')?.dataset.axis ?? '',
                    align: cs.textAlign,
                    // Плотная раскладка (ось методов — десять вершин): подписи
                    // идут рельсами по сторонам схемы, а не у вершин.
                    dense: stage.classList.contains('style-radar-stage--dense'),
                    svgLeft: Math.round(rb.left),
                    svgRight: Math.round(rb.right),
                    svgCenter: Math.round(rb.left + rb.width / 2),
                    ax: Math.round(sb.left + parseFloat(cs.left)),
                    ay: Math.round(sb.top + parseFloat(cs.top)),
                    vx: Math.round(rb.left + rb.width * (0.5 + dx)),
                    vy: Math.round(rb.top + rb.height * (0.5 + dy)),
                    l: Math.round(b.left), t: Math.round(b.top),
                    r: Math.round(b.right), b: Math.round(b.bottom),
                    lines,
                    // Отступ подписи от верха секции — его сравнивают с отступом
                    // заголовка оси: первая строка подписи встаёт на первую строку
                    // заголовка (эталон 29.11.2026).
                    topFromChart: Math.round(
                        b.top - n.closest('.style-chart').getBoundingClientRect().top),
                    centerX: Math.round(b.left + b.width / 2),
                };
            }),
            // Заголовок оси — в левом верхнем углу секции.
            titleSpots: [...document.querySelectorAll('.style-chart-title')].map((t) => {
                const b = t.getBoundingClientRect();
                const s = t.closest('.style-chart').getBoundingClientRect();
                const cs = getComputedStyle(t);
                const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.25;
                return {
                    axis: t.closest('.style-chart')?.dataset.axis ?? '',
                    x: Math.round(b.left - s.left), y: Math.round(b.top - s.top),
                    w: Math.round(b.width), h: Math.round(b.height),
                    // Слово не рвётся посреди: при `overflow-wrap: normal`
                    // слишком длинное слово вылезло бы за колонку.
                    overflow: Math.round(t.scrollWidth - t.clientWidth),
                    lines: Math.round(b.height / line),
                    text: t.textContent.trim(),
                };
            }),
            // Смещение центра радара вправо от середины ячейки, в процентах.
            radarShift: (() => {
                const figure = document.querySelector('.style-chart-figure');
                const radar = figure?.querySelector('.chart-radar');
                if (!figure || !radar) return null;
                const f = figure.getBoundingClientRect();
                const r = radar.getBoundingClientRect();
                return Math.round(((r.left + r.width / 2) - (f.left + f.width / 2)) / f.width * 100);
            })(),
            // Узкий слот: подписи уходят под диаграмму списком, узлы не стоят
            // у вершин (эталон допускает такой переход на узкой ширине).
            compact: (() => {
                const stage = document.querySelector('.style-radar-stage');
                return stage ? getComputedStyle(stage).display === 'flex' : false;
            })(),
            sectors: document.querySelectorAll('.chart-ring-sector').length,
            visibleFigure: (() => {
                const figure = document.querySelector('.style-chart-figure');
                if (!figure) return '';
                return figure.querySelector('.chart-radar') &&
                    figure.querySelector('.chart-radar').checkVisibility()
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
            radar: radarEl ? radarEl.checkVisibility() : false,
            ring: ringEl ? ringEl.checkVisibility() : false,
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
            radar: radarEl ? radarEl.checkVisibility() : false,
            ring: ringEl ? ringEl.checkVisibility() : false,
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
                radar: radarEl ? radarEl.checkVisibility() : false,
                ring: ringEl ? ringEl.checkVisibility() : false,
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
                radar: radarEl ? radarEl.checkVisibility() : false,
                ring: ringEl ? ringEl.checkVisibility() : false,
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


async def check_hint_scroll(page, label: str) -> list[str]:
    """Прокрутка не перехватывается подсказкой.

    Колесо над плашкой должно прокручивать страницу: пока курсор над
    подсказкой, читатель не мог уйти вниз — прокрутка уходила в саму
    плашку и там замирала (решение пользователя 01.12.2026).
    """
    problems: list[str] = []
    # Страница должна быть длиннее окна: иначе прокручивать нечего.
    await page.evaluate("() => { document.body.style.paddingBottom = '2000px'; window.scrollTo(0, 0); }")
    await page.wait_for_timeout(120)
    await page.mouse.move(4, 4)
    # Подсказка дожидается уходящей мыши (пауза 900 мс): проверка начинается
    # с чистого состояния, иначе плашка предыдущего шага закрыла бы новую.
    await page.wait_for_timeout(1000)
    await page.hover(".style-plate-link")
    await page.wait_for_timeout(400)
    box = await page.evaluate("""() => {
        const tip = document.querySelector(".style-plate-link")
            ?.closest(".style-plate")?.querySelector(":scope > .witness-popup");
        const r = tip?.getBoundingClientRect();
        return r ? {x: r.left + r.width / 2, y: r.top + r.height / 2} : null;
    }""")
    if not box:
        problems.append(f"{label}: подсказка не найдена для проверки прокрутки")
        await page.evaluate("() => { document.body.style.paddingBottom = ''; window.scrollTo(0, 0); }")
        return problems
    # Указатель — внутри плашки: колесо должно уйти странице.
    await page.mouse.move(box["x"], box["y"], steps=10)
    await page.wait_for_timeout(200)
    over_tip = await page.evaluate("""() => {
        const tip = document.querySelector(".style-plate-link")
            ?.closest(".style-plate")?.querySelector(":scope > .witness-popup");
        if (!tip) return false;
        const r = tip.getBoundingClientRect();
        const under = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return Boolean(under && tip.contains(under));
    }""")
    if not over_tip:
        problems.append(f"{label}: указатель не попал в подсказку — прокрутку нечем проверять")
    before = await page.evaluate("() => window.scrollY")
    await page.mouse.wheel(0, 400)
    await page.wait_for_timeout(300)
    after = await page.evaluate("() => window.scrollY")
    if after <= before:
        problems.append(f"{label}: подсказка перехватила прокрутку — было {before}, стало {after}")
    await page.evaluate("() => { document.body.style.paddingBottom = ''; window.scrollTo(0, 0); }")
    return problems


async def check_compact_hints(page, label: str, requests: list[str]) -> list[str]:
    """Подсказка сводки: приходит по требованию, встаёт в строку, видна по
    наведению и по фокусу с клавиатуры.

    Свидетельства отдаёт перехваченный запрос: стенд проверяет механику
    виджета, а не данные БД.
    """
    problems: list[str] = []
    # Плашка понятия (эпоха или направление): подсказка — её потомок.
    await page.hover(".style-plate-link")
    await page.wait_for_timeout(250)
    plate = await page.evaluate("""() => {
        const trigger = document.querySelector(".style-plate-link");
        const tip = trigger?.closest(".style-plate")?.querySelector(":scope > .witness-popup");
        const box = tip?.getBoundingClientRect();
        const link = trigger?.getBoundingClientRect();
        const slot = document.querySelector(".style-summary")?.getBoundingClientRect();
        return {
            found: Boolean(tip),
            visible: tip ? getComputedStyle(tip).display !== "none" : false,
            id: tip?.id ?? "",
            described: trigger?.getAttribute("aria-describedby") ?? "",
            width: box ? Math.round(box.width) : 0,
            inside: Boolean(box && slot) &&
                box.left >= slot.left - 1 && box.right <= slot.right + 1,
            // Подсказка стоит прямо под понятием: её левый край — у левого
            // края ссылки, верхний — под её низом.
            near: Boolean(box && link) ?
                Math.abs(box.left - link.left) <= 4 &&
                box.top >= link.bottom - 1 && box.top - link.bottom <= 40 : false,
        };
    }""")
    if not plate["found"]:
        problems.append(f"{label}: подсказка не встала в плашку понятия")
    if not plate["visible"]:
        problems.append(f"{label}: подсказка плашки не показана при наведении")
    if not plate["id"] or plate["described"] != plate["id"]:
        problems.append(f"{label}: подсказка не связана с понятием — {plate}")
    if plate["width"] > 400:
        problems.append(f"{label}: подсказка шире своей строки — {plate['width']} px")
    if not plate["inside"]:
        problems.append(f"{label}: подсказка вышла за край слота — {plate}")
    if not plate["near"]:
        problems.append(f"{label}: подсказка стоит не под понятием — {plate}")
    # Адрес запроса — понятие и его ось (Р22, Р15).
    if not requests:
        problems.append(f"{label}: подсказку не запросили")
    elif not all(part in requests[-1] for part in ("part=hint", "concept=", "axis=")):
        problems.append(f"{label}: адрес подсказки не тот — {requests[-1]}")
    # Узел радара: подсказка — его потомок, рядом с названием понятия.
    # Курсор уводим: подсказка плашки лежит поверх схемы и перехватывает
    # наведение, пока её не убрали.
    await page.mouse.move(4, 4)
    await page.wait_for_timeout(150)
    await page.hover(".style-radar-node .style-radar-link")
    await page.wait_for_timeout(250)
    node = await page.evaluate("""() => {
        const trigger = document.querySelector(".style-radar-node .style-radar-link");
        const tip = trigger?.closest(".style-radar-node, .style-radar-item")
            ?.querySelector(".witness-popup");
        const box = tip?.getBoundingClientRect();
        const link = trigger?.getBoundingClientRect();
        const slot = document.querySelector(".style-summary")?.getBoundingClientRect();
        return {
            found: Boolean(tip),
            visible: tip ? getComputedStyle(tip).display !== "none" : false,
            inside: Boolean(box && slot) &&
                box.left >= slot.left - 1 && box.right <= slot.right + 1,
            near: Boolean(box && link) ?
                Math.abs(box.left - link.left) <= 4 &&
                box.top >= link.bottom - 1 && box.top - link.bottom <= 40 : false,
        };
    }""")
    if not node["found"]:
        problems.append(f"{label}: подсказка не встала в узел радара")
    if not node["visible"]:
        problems.append(f"{label}: подсказка узла не показана при наведении")
    if not node["inside"]:
        problems.append(f"{label}: подсказка узла вышла за край слота — {node}")
    if not node["near"]:
        problems.append(f"{label}: подсказка узла стоит не под понятием — {node}")
    # Фокус с клавиатуры: подсказка появляется и без мыши (Р19).
    await page.evaluate("""() => {
        document.querySelector(".style-plate-link")?.focus();
    }""")
    await page.wait_for_timeout(250)
    focus = await page.evaluate("""() => {
        const trigger = document.querySelector(".style-plate-link");
        const tip = trigger?.closest(".style-plate")?.querySelector(":scope > .witness-popup");
        return {
            focused: document.activeElement === trigger,
            visible: tip ? getComputedStyle(tip).display !== "none" : false,
        };
    }""")
    if not focus["focused"]:
        problems.append(f"{label}: ссылка понятия не получила фокус")
    if not focus["visible"]:
        problems.append(f"{label}: подсказка не показана по фокусу")
    # Мостик: указатель идёт от понятия к источнику в подсказке — по дороге он
    # пересекает зазор между ними, и подсказка не должна погаснуть. Без мостика
    # указатель попадал в щель, подсказка гасла и до источника было не дотянуться.
    # Проверяем оба вида: у узла подпись — низ его блока, и щель под ней ничем
    # не прикрыта, у плашки блок выше подписи.
    # Фокус снять: подсказка по фокусу держится, пока фокус на ссылке, и она
    # закрыла бы узел от наведения.
    await page.evaluate("() => document.activeElement?.blur()")
    for holder_sel, trigger_sel, kind in (
        (".style-plate", ".style-plate-link", "плашка"),
        (".style-radar-node", ".style-radar-node .style-radar-link", "узел"),
    ):
        await page.mouse.move(4, 4)
        await page.wait_for_timeout(150)
        await page.hover(trigger_sel)
        await page.wait_for_timeout(250)
        target = await page.evaluate("""([holder, trigger]) => {
            const tip = document.querySelector(trigger)
                ?.closest(holder)?.querySelector(":scope > .witness-popup");
            const link = tip?.querySelector("a");
            const box = link?.getBoundingClientRect();
            return box ? {x: box.left + box.width / 2, y: box.top + box.height / 2} : null;
        }""", [holder_sel, trigger_sel])
        if not target:
            problems.append(f"{label} ({kind}): в подсказке нет ссылки-источника")
            continue
        await page.mouse.move(target["x"], target["y"], steps=30)
        await page.wait_for_timeout(150)
        reach = await page.evaluate("""([holder, trigger]) => {
            const tip = document.querySelector(trigger)
                ?.closest(holder)?.querySelector(":scope > .witness-popup");
            const visible = tip ? getComputedStyle(tip).display !== "none" : false;
            const link = tip?.querySelector("a");
            const box = link?.getBoundingClientRect();
            const under = box ?
                document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) : null;
            return {
                visible,
                inside: Boolean(under && tip && tip.contains(under)),
            };
        }""", [holder_sel, trigger_sel])
        if not reach["visible"]:
            problems.append(f"{label} ({kind}): подсказка погасла, пока указатель шёл к источнику")
        if not reach["inside"]:
            problems.append(f"{label} ({kind}): до источника мышью не дотянуться — {reach}")
    return problems


def serve_page(page_html: str) -> tuple[socketserver.TCPServer, int]:
    """Фикстуру отдаём по HTTP, а не файлом.

    Клиент ходит в API `fetch`-ом, а браузер со страницы `file://` такие
    запросы блокирует: подсказка не дошла бы никогда.
    """
    class Handler(http.server.BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 — имя из стандартной библиотеки
            body = page_html.encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):  # noqa: D102 — тишина стенда
            pass

    httpd = socketserver.TCPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, int(httpd.server_address[1])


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
            # Подсказки приходят по требованию: запрос отвечает стенд.
            hint_requests: list[str] = []

            async def hint_handler(route, request):
                hint_requests.append(request.url)
                await route.fulfill(
                    status=200,
                    content_type="application/json",
                    body=json.dumps({"html": HINT_HTML}, ensure_ascii=False),
                )

            await page.route("**/api/v1/entities/*/style-analysis*", hint_handler)
            with tempfile.TemporaryDirectory() as tmp:
                path = Path(tmp) / "fixture.html"
                path.write_text(build_page(widget, client, width), encoding="utf-8")
                # Ту же фикстуру отдаём по HTTP: клиент ходит в API fetch-ом,
                # а со страницы file:// браузер такие запросы блокирует.
                httpd, port = serve_page(path.read_text(encoding="utf-8"))
                await page.goto(f"http://127.0.0.1:{port}/", wait_until="load")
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
                # Подписи — в узлах радара: узлов столько же, сколько точек,
                # и каждый узел стоит у вершины своей оси на внешнем кольце
                # (эталон 29.11.2026). На узком слоте подписи уходят под
                # диаграмму списком — там проверять место нечего.
                if info["nodes"] != info["radarDots"]:
                    problems.append(
                        f"{label}: узлов {info['nodes']}, точек {info['radarDots']}"
                    )
                if not info["compact"]:
                    for spot in info["nodeSpots"]:
                        if spot["dense"]:
                            # Плотная раскладка: подписи стоят рельсами по
                            # сторонам схемы — справа от диаграммы, слева от неё
                            # или по центру над ней и под ней.
                            if spot["anchor"] == "start" and spot["l"] < spot["svgRight"] - 2:
                                problems.append(
                                    f"{label}: подпись {spot['key']} не справа от схемы — "
                                    f"{spot['l']} против {spot['svgRight']}"
                                )
                            if spot["anchor"] == "end" and spot["r"] > spot["svgLeft"] + 2:
                                problems.append(
                                    f"{label}: подпись {spot['key']} не слева от схемы — "
                                    f"{spot['r']} против {spot['svgLeft']}"
                                )
                            if spot["anchor"] == "middle" and abs(
                                spot["centerX"] - spot["svgCenter"]
                            ) > 2:
                                problems.append(
                                    f"{label}: подпись {spot['key']} не по центру схемы — "
                                    f"{spot['centerX']} против {spot['svgCenter']}"
                                )
                            continue
                        if spot["valign"] == "bottom":
                            # Верхняя подпись стоит на линии заголовка оси и не
                            # наезжает на вершину (эталон 29.11.2026).
                            if abs(spot["centerX"] - spot["vx"]) > 2:
                                problems.append(
                                    f"{label}: верхняя подпись {spot['key']} не по центру вершины — "
                                    f"{spot['centerX']} против {spot['vx']}"
                                )
                            if spot["b"] > spot["vy"] + 2:
                                problems.append(
                                    f"{label}: верхняя подпись {spot['key']} накрыла вершину — "
                                    f"{spot['b']} против {spot['vy']}"
                                )
                        else:
                            if abs(spot["ax"] - spot["vx"]) > 1 or abs(spot["ay"] - spot["vy"]) > 1:
                                problems.append(
                                    f"{label}: узел {spot['key']} не у вершины — "
                                    f"({spot['ax']},{spot['ay']}) против ({spot['vx']},{spot['vy']})"
                                )
                        if spot["anchor"] == "start" and spot["ax"] < spot["vx"]:
                            problems.append(f"{label}: узел {spot['key']} справа не справа")
                        if spot["anchor"] == "end" and spot["ax"] > spot["vx"]:
                            problems.append(f"{label}: узел {spot['key']} слева не слева")
                    # Первая строка верхней подписи — на первой строке заголовка
                    # оси: обе начинаются от верха секции на одном отступе.
                    titles = {t["axis"]: t for t in info["titleSpots"]}
                    for spot in info["nodeSpots"]:
                        # Верхняя подпись — та, что стоит над диаграммой: в
                        # обычной раскладке это узел над вершиной, в плотной —
                        # верхний ряд рельсы.
                        if spot["valign"] != "bottom" or spot["anchor"] != "middle":
                            continue
                        title = titles.get(spot["axis"])
                        if not title:
                            continue
                        if abs(spot["topFromChart"] - title["y"]) > 2:
                            problems.append(
                                f"{label}: верхняя подпись {spot['key']} не на линии заголовка — "
                                f"{spot['topFromChart']} против {title['y']}"
                            )
                    # Подписи одного радара не наезжают друг на друга. Сравниваем
                    # видимый текст, а не блоки узлов: у центральной подписи блок
                    # шире текста, и по блокам наложение видно там, где текст
                    # не налезает. Группируем по оси (радару), а не по
                    # координатам самого узла — иначе каждый узел попадает в
                    # свою группу и проверка молчит.
                    by_axis: dict[str, list] = {}
                    for spot in info["nodeSpots"]:
                        by_axis.setdefault(spot["axis"], []).append(spot)
                    for spots in by_axis.values():
                        for i in range(len(spots)):
                            for j in range(i + 1, len(spots)):
                                a, b = spots[i], spots[j]
                                for line_a in a["lines"]:
                                    for line_b in b["lines"]:
                                        overlap_x = min(line_a[2], line_b[2]) - max(line_a[0], line_b[0])
                                        overlap_y = min(line_a[3], line_b[3]) - max(line_a[1], line_b[1])
                                        # Вертикальный запас 4 px — это межстрочный
                                        # отступ (интерлиньяж): боксы строк могут
                                        # соприкасаться, а глифы не наезжают.
                                        if overlap_x > 2 and overlap_y > 4:
                                            problems.append(
                                                f"{label}: подписи {a['key']} и {b['key']} наложены "
                                                f"({overlap_x}×{overlap_y} px)"
                                            )
                                            break
                                    else:
                                        continue
                                    break
                    # Диаграмма смещена вправо от середины ячейки (центр около
                    # 54%) — а в плотной раскладке она в центре: подписи идут
                    # с двух сторон, и места справа от диаграммы для них нет.
                    dense = any(spot["dense"] for spot in info["nodeSpots"])
                    low, high = (-1, 1) if dense else (2, 6)
                    if info["radarShift"] is None or not (low <= info["radarShift"] <= high):
                        problems.append(f"{label}: радар не смещён вправо — {info['radarShift']}")
                # Заголовок оси — в левом верхнем углу секции.
                for spot in info["titleSpots"]:
                    if spot["x"] > 2 or spot["y"] > 20:
                        problems.append(f"{label}: заголовок оси не в углу — {spot}")
                    # Слово не рвётся посреди (эталон 29.11.2026: заголовок —
                    # «МЕТОД ФОРМООБРАЗОВАНИЯ» двумя строками, слова целиком).
                    if spot["overflow"] > 1:
                        problems.append(
                            f"{label}: слово в заголовке вылезло за колонку — {spot}"
                        )
                    if spot["lines"] > 2:
                        problems.append(
                            f"{label}: заголовок в {spot['lines']} строки — {spot}"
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
                # Подсказка сводки: по требованию, в строке, по наведению и фокусу.
                # Проверяем, пока радар на экране: узлы радара — одни из триггеров.
                problems.extend(await check_compact_hints(page, label, hint_requests))
                # Прокрутка под подсказкой: колесо должно уходить странице.
                problems.extend(await check_hint_scroll(page, label))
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
