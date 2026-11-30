"""Период обхода сайта, общий для его каналов. Время в UTC."""
import json
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from .pilot import source_uid


def site_uid(url):
    host = urlsplit(url).hostname
    return source_uid("site/" + host.lower().removeprefix("www."))


def due(root, site, hours, last=None, hourly=False):
    path = root / "inbox" / "source-schedules" / (site + ".json")
    try:
        setting = json.loads(path.read_text(encoding="utf8"))
    except FileNotFoundError:
        setting = {}
    hours = setting.get("hours", hours)
    start = datetime.fromisoformat(setting["at"]) if setting else None
    if last:
        previous = datetime.fromisoformat(last)
        if hourly:
            previous = previous.replace(minute=0, second=0, microsecond=0)
        start = max(start, previous) if start else previous
    return start + timedelta(hours=hours) if start else datetime.min.replace(tzinfo=timezone.utc)
