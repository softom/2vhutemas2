"""Integration check for an isolated restored DB, matching API and disposable robot root."""
import os
import uuid
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from robot import prepare, publish


def check(root, api):
    log = lambda *args, **kwargs: None
    key = "check-stage0-" + uuid.uuid4().hex[:12]
    prepared = root / ".state" / "prepared" / f"{key}.json"
    slot = lambda action, **kwargs: api.call("POST", "/news-robot/queue", json={
        "action": action, "story_key": key, **kwargs})
    preview = lambda: api.call("GET", f"/news-robot/prepared/{key}")
    story = lambda title: {"news": {"title": title, "paragraphs": [title]}, "candidate": {}}
    assert not prepared.exists()
    prepare._write(prepared, {"story_key": key, "status": "готово", "story": story("Редакция A")})
    slot("add")
    publish.run(root, log)
    rec = preview()
    entity = f"/entities/{rec['entity_id']}"
    get = lambda: api.call("GET", entity)
    assert get()["title_ru"] == "Редакция A"
    api.call("POST", "/news-robot/regenerate", json={"story_key": key, "note": "Уточнить"})
    assert publish.run(root, log, now_all=True) == 0
    pipeline = SimpleNamespace(Run=SimpleNamespace, write_story=lambda *a, **kw: story("Редакция B"))
    with patch.object(prepare, "_story_inputs", return_value=({"lead_item":"test"},{"test":{}},{})):
        assert prepare.regenerate(root, SimpleNamespace(live=True), log, pipeline, None) == 1
    assert publish.run(root, log, now_all=True) == 0
    assert get()["title_ru"] == "Редакция B"
    # A concurrent human edit during the next generation must survive its PATCH.
    api.call("POST", "/news-robot/regenerate", json={"story_key": key})
    with patch.object(prepare, "_story_inputs", return_value=({"lead_item":"test"},{"test":{}},{})):
        assert prepare.regenerate(root, SimpleNamespace(live=True), log, pipeline, None) == 1
    api.call("PATCH", entity, json={"base_revision_id":get()["latest_revision_id"], "title_ru":"Ручная версия"})
    assert publish.run(root, log, now_all=True) == 0
    assert preview()["sync_pending"] and get()["title_ru"] == "Ручная версия"
    revision = preview()["review_revision_id"]
    slot("approve", keep_manual=True, revision_id=revision, generation_id=preview()["generation_id"])
    publish.run(root, log)
    api.call("PATCH", entity, json={"base_revision_id":revision, "title_ru":"Авторская правка"})
    assert publish.run(root, log, now_all=True) == 0
    # Remove after the scheduler has read the old queue but before its commit lock.
    original_lock = publish.release_lock
    def remove_before_commit(root):
        slot("remove")
        return original_lock(root)
    with patch.object(publish, "release_lock", side_effect=remove_before_commit):
        assert publish.run(root, log, now_all=True) == 0
    assert get()["status"] == "archived" and get()["title_ru"] == "Авторская правка"
    assert publish.run(root, log, now_all=True) == 0
    slot("remove")
    slot("add")
    assert get()["status"] == "draft" and get()["title_ru"] == "Авторская правка"
    assert publish.run(root, log, now_all=True) == 0
    revision = preview()["review_revision_id"]
    slot("approve", revision_id=revision, generation_id=preview()["generation_id"])
    # Simulate a successful API publication followed by loss of the worker's local write.
    api.call("POST", entity+"/publish", json={"revision_id":revision,"require_current":True})
    assert publish.run(root, log, now_all=True) == 1
    assert preview()["published_revision_id"] == revision
    assert publish.run(root, log, now_all=True) == 0
    print("OK: regenerate, review, concurrent edit, archive, restore, replay")


if __name__ == "__main__":
    if os.environ.get("NEWS_API_BASE") != "http://127.0.0.1:7073/api/v1" or os.environ.get("ISOLATED_RESTORE_TEST") != "1":
        raise SystemExit("Requires isolated restore container")
    check(Path("/test-robot"), publish.Api())
