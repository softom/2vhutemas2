"""Ручная Находка по официальной странице конкурса Buildner."""

import re
from datetime import datetime
from urllib.parse import urlsplit

from bs4 import BeautifulSoup

from . import findings, pilot
from .fetch import Fetcher


def collect(url, store, actor):
    address = urlsplit(url)
    if address.scheme != "https" or address.netloc != "architecturecompetitions.com":
        raise ValueError("Нужна HTTPS-страница конкурса Buildner")
    fetcher = Fetcher()
    try:
        response = fetcher.get(url)
        if urlsplit(str(response.url)).netloc != address.netloc:
            raise ValueError("Страница перенаправлена за пределы сайта организатора")
        page = BeautifulSoup(response.content, "html.parser")
    finally:
        fetcher.close()
    text = " ".join(" ".join(page.stripped_strings).split())
    title = page.find("h1")
    if not title:
        raise ValueError("Нет названия конкурса")
    title = " ".join(title.stripped_strings)
    dates = {}
    for name, label in (("registration", "Closing date for registration"),
                        ("submission", "Closing date for project submission")):
        match = re.search(label + r"\s+(\d{1,2} [A-Za-z]+ \d{4})", text, re.I)
        if not match:
            raise ValueError("Не удалось подтвердить срок: " + label)
        dates[name] = datetime.strptime(match[1], "%d %B %Y").date().isoformat()
    excerpts = [f"{title}. Регистрация до {dates['registration']}. Приём проектов до {dates['submission']}."]
    for label, length in (("open to all", 260), ("Closing date for registration", 550),
                          ("Registration fees", 600), ("PRIZE FUND", 90)):
        start = text.casefold().find(label.casefold())
        if start >= 0:
            excerpts.append(text[start:start + length])
    return findings.save(store, pilot.source_uid("buildner"), actor, dict(
        url=url, text="\n".join(excerpts), published_at=None, access="abstract_only", media=[], urls=[],
        metadata=dict(title=title, language="en", competition=dates)))
