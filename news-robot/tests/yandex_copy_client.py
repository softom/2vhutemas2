"""Run against the loopback-only api/tests/yandex_copy.ts fixture."""
import os
from uuid import uuid4

import httpx
from robot.dossier_sources import SearchBlocked, yandex

uid = str(uuid4())
assert yandex("empty", uid, 20, 5) == ([], 5)
assert yandex("empty", uid, 20, 5) == ([], 0)
try:
    yandex("retry", uid, 20, 5)
except httpx.HTTPStatusError:
    pass
else:
    raise AssertionError("expected timeout")
assert yandex("retry", uid, 20, 5) == (["https://example.org/article"], 5)
try:
    yandex("over budget", uid, 15, 5)
except SearchBlocked:
    pass
else:
    raise AssertionError("expected budget stop")
r = httpx.get(os.environ["NEWS_API_BASE"].replace("/api/v1", "/verify"),
              headers={"Authorization": "Bearer fixture"})
r.raise_for_status()
print(r.json())
