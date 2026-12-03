"""Шаги 2–3. Один атомарный снимок хранит версии, корпуса и ручные решения."""

from collections import defaultdict
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from itertools import chain
import tempfile
from uuid import UUID, uuid4

from . import corpora, pilot, selection
from .llm import LLMError
from .signals import freshness_reason, publication_day, day, extract, interpret, ref, uid


@contextmanager
def transaction(folder):
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "stage2.lock").open("a+b") as lock:
        if os.name == "nt":
            import msvcrt

            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl

            fcntl.flock(lock, fcntl.LOCK_EX)
        path = folder / "stage2.json"
        state = corpora.read(
            path,
            {
                "format": 1,
                "signals": {},
                "stories": {},
                "memory": {},
                "pins": {},
                "commands": {},
                "active": {},
            },
        )
        if state["format"] != 1:
            raise ValueError("Неизвестная версия хранилища этапа 2")
        yield state
        name = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf8", dir=folder, delete=False) as tmp:
                name = tmp.name
                json.dump(state, tmp, ensure_ascii=False, separators=(",", ":"))
                tmp.flush()
                os.fsync(tmp.fileno())
            os.replace(name, path)
        finally:
            if name:
                Path(name).unlink(missing_ok=True)


def version(store, key, body, actor, step, op=None):
    versions = store.setdefault(key, [])
    if versions and all(versions[-1][k] == v for k, v in body.items()):
        return versions[-1]
    row = dict(
        uid=key,
        version=len(versions) + 1,
        actor_uid=actor,
        at=datetime.now(timezone.utc).isoformat(),
        operation_uid=op or str(uuid4()),
        **body
    )
    if step:
        row.update(schema_version=1, step=step)
    versions.append(row)
    return row


def latest_findings(folder):
    for d in sorted(folder.iterdir()):
        if not d.is_dir():
            continue
        versions = [int(p.name) for p in d.iterdir() if p.name.isdecimal()]
        if not versions:
            continue
        path = d / str(max(versions))
        yield json.loads((path / "finding.json").read_text(encoding="utf8")), json.loads(
            (path / "source.json").read_text(encoding="utf8")
        )


def active_members(state):
    return {member: key for key, members in state["active"].items() for member in members}


def consolidate(state, actor, operation=None):
    items = state["evidence"]
    for key, (signal_version, addresses) in state.get("publication_identity", {}).items():
        if key in items and state["signals"][key][-1]["version"] == signal_version:
            items[key]["urls"] = addresses
    previous = active_members(state)
    prior_refs = {g: ref(s[-1]) for g, s in state["stories"].items()}
    groups = defaultdict(list)
    index = corpora.Index(items)
    confirmed = defaultdict(set)
    distinct = defaultdict(set)
    for key, edge in state.get("source_edges", {}).items():
        if key not in items or edge.get("status") != "read" or edge.get("finding") not in state["signals"][key][-1]["inputs"]:
            continue
        for other, match in edge.get("matches", {}).items():
            if other in items and match["relation"] in ("supports", "partial", "contradicts"):
                confirmed[key].add(other)
                confirmed[other].add(key)
    for decision in state.get("event_pairs", []):
        a, b = decision["pair"]
        if decision["kind"] == "signal" and decision["verdict"] in ("part_of", "same_event") and all(
            k in items and state["signals"][k][-1]["version"] == v for k, v in zip((a, b), decision["versions"])
        ):
            target = distinct if decision["verdict"] == "part_of" else confirmed
            target[a].add(b)
            target[b].add(a)
    # Contract identity edges before comparing headlines. A feature from the
    # same announcement need not independently match every other account.
    leaders = {k:k for k in items}
    def leader(k):
        while leaders[k] != k:
            leaders[k] = leaders[leaders[k]]
            k = leaders[k]
        return k
    identities = {}
    for key in sorted(items):
        if key in state["pins"]:
            continue
        ev = items[key]
        for tag, values in (("url", ev.get("urls", []) + ev.get("primary_refs", [])),
                            ("doi", [ev["doi"]] if ev.get("doi") else [])):
            for value in values:
                other = identities.setdefault((tag, value), key)
                leaders[leader(key)] = leader(other)
        for other in confirmed[key]:
            if other not in state["pins"]:
                leaders[leader(key)] = leader(other)
    components = defaultdict(list)
    for k in items:
        components[leader(k)].append(k)
    def compatible(a, b):
        return b not in distinct[a] and (leader(a) == leader(b) or corpora.compare(items[a], items[b]))
    assigned = {}
    # Preserve established story UIDs; a new publication cannot rename the earlier story.
    for key in sorted(items, key=lambda k: (k not in previous, k)):
        if key in state["pins"]:
            group = state["pins"][key]
        else:
            group = previous.get(key, uid("story", key))
            for other in sorted(components[leader(key)]) + [k for k, _ in index.matches(items[key])]:
                if other not in assigned or other in state["pins"]:
                    continue
                target = assigned[other]
                if all(compatible(key, m) for m in groups[target]):
                    group = target
                    break
            if groups[group] and not all(compatible(key, m) for m in groups[group]):
                group = uid("regroup", key)
        groups[group].append(key)
        assigned[key] = group

    for group, members in groups.items():
        members.sort()
        inputs = [ref(state["signals"][k][-1]) for k in members]
        lead = min(
            members,
            key=lambda k: (
                items[k]["role"] != "primary",
                {"full": 0, "abstract_only": 1, "unavailable": 2}[items[k]["access"]],
                items[k].get("version_kind") == "preprint",
                not items[k].get("doi"),
                k,
            ),
        )
        history = state["stories"].get(group, [])
        last = history[-1] if history else {}
        reasons = set()
        hits = {corpus: set() for corpus in ("raw", "rejected", "published")}
        for key in members:
            for criterion, score in items[key].get("assessment", {}).items():
                reasons.add((criterion, f"{score['points']}/{selection.CRITERIA[criterion]} · {score['reason']}"))
            for corpus, matches in state["matches"][key].items():
                for target, reason in matches:
                    hits[corpus].add(target)
                    reasons.add((corpus, reason))
        for member in members:
            edge = state.get("source_edges", {}).get(member, {})
            for target, result in edge.get("matches", {}).items():
                reasons.add(("source", result["relation"] + " · " + target + " · " + result["reason"]))
        if len(members) > 1:
            reasons.add(
                (
                    "raw",
                    (
                        "ручное объединение"
                        if any(k in state["pins"] for k in members)
                        else "совпадение сигналов"
                    ),
                )
            )
        parents = sorted({previous[k] for k in members if k in previous and previous[k] != group})
        action = operation["action"] if operation and group in operation["affected"] else "group"
        olddata = last.get("data", {})
        data = dict(
            category_uid=items[lead]["category"],
            summary=items[lead]["title"],
            arguments=[
                {"uid": uid("argument", group, c, r), "text": c + ": " + r} for c, r in sorted(reasons)
            ],
        )
        for c, keys in hits.items():
            refs = {k: ref(state["memory"][k][-1]) for k in sorted(keys)}
            if c == "raw":
                refs.update({r["uid"]: r for r in inputs})
            data[c] = [refs[k] for k in sorted(refs)]
        changed = any(olddata.get(k) != v for k, v in data.items()) or last.get("inputs") != inputs
        manual = operation and group in operation["affected"]
        if not changed and not manual:
            continue
        data.update(operation=action, supersedes=[prior_refs[p] for p in parents])
        if last:
            data["supersedes"].append(ref(last))
        version(
            state["stories"],
            group,
            dict(inputs=inputs, data=data),
            actor,
            3,
            operation["id"] if manual else None,
        )
    state["active"] = dict(groups)


def run(folder, findings, legacy, site, actor, today=None, llm=None, decision_dir=None, science_llm=None, require_llm=False, max_signal_calls=None):
    actor = str(UUID(str(actor)))
    today = today or datetime.now(timezone.utc).date()
    if not findings.is_dir():
        raise ValueError("Сначала выполните сбор Находок пилота")
    # Read source inputs while holding the lock so a stale run cannot overwrite a newer build.
    with transaction(folder) as s:
        tables = {c: {} for c in ("raw", "rejected", "published")}
        decision_dir = decision_dir or folder.parent.parent / "inbox" / "selection-memory"
        examples = selection.science_examples(decision_dir) if science_llm else []
        for corpus, key, row in chain(corpora.legacy_rows(legacy, site), selection.rejections(decision_dir)):
            if corpus == "rejected" and not row.get("sources") and key in s["memory"]:
                row["sources"] = s["memory"][key][-1]["snapshot"].get("sources", [])
            version(s["memory"], key, dict(corpus=corpus, snapshot=row), actor, None)
            tables[corpus][key] = corpora.evidence(row)
        # A decision snapshot survives pool cleanup, including its source addresses.
        for key, versions in s["memory"].items():
            r = versions[-1]
            if r["corpus"] == "rejected":
                tables["rejected"][key] = corpora.evidence(r["snapshot"])
        indices = {k: corpora.Index(rows) for k, rows in tables.items()}
        items = {}
        pending = {}
        matches = {}
        skipped = defaultdict(int)
        calls = 0
        admitted = defaultdict(list)
        for key in s.get("evidence", {}):
            latest = s["signals"][key][-1]
            for origin in latest["inputs"]:
                admitted[(origin["uid"], origin["version"])].append(key)
        incoming = latest_findings(findings)
        if llm and max_signal_calls is not None:
            incoming = sorted(incoming, key=lambda row: row[0]["at"], reverse=True)
            failures = s.setdefault("signal_failures", {})
            incoming.sort(key=lambda row: failures.get(uid("signal-headline-tags-v2", row[0]["uid"], row[0]["version"]), 0))
        first_batches = s.setdefault("source_first_batch", {})
        initial_sources = set(first_batches) | {e.get("source_uid") for e in s.get("evidence", {}).values()}
        for finding, meta in incoming:
            if finding["version"] <= s.get("archived_finding_versions", {}).get(finding["uid"], 0):
                skipped["archived_finding"] += 1
                continue
            interpretation = None
            cache = s.setdefault("interpretations", {})
            cache_key = uid("signal-headline-tags-v2", finding["uid"], finding["version"])
            interpretation = cache.get(cache_key)
            selected = s.get("selected_interpretations", {}).get(finding["uid"], {}).get(str(finding["version"]))
            if selected and selected.get("source_channel") and selected.get("category_uid"):
                meta = dict(meta, approved_channel=selected["source_channel"], category_uid=selected["category_uid"])
            source = finding["data"]["source_uid"]
            batch = first_batches.setdefault(source, [])
            if source not in initial_sources and publication_day(finding, meta) is None:
                batch.append(finding["uid"])
            reason = freshness_reason(finding, meta, today)
            if reason:
                skipped[reason] += 1
                for key in admitted[(finding["uid"], finding["version"])]:
                    evidence = s["evidence"][key]
                    if reason == "outside_freshness_window" and evidence["category"] != pilot.SCI:
                        items[key] = evidence
                        pending[key] = (dict(s["signals"][key][-1]["data"]), ref(finding))
                continue
            if not selected and interpretation is None and llm and (finding["data"]["source_uid"] in pilot.BY_UID or meta.get("category_uid") and
                        finding["data"]["source_uid"] == pilot.source_uid(meta.get("approved_channel", ""))):
                if max_signal_calls is None or calls < max_signal_calls:
                    calls += 1
                    try:
                        interpretation = interpret(finding, meta, llm, today=today)
                        extract(finding, meta, interpretation)
                    except (ValueError, LLMError):
                        if not require_llm:
                            raise
                        interpretation = None
                        skipped["signal_model_error"] += 1
                        if max_signal_calls is not None:
                            failures[cache_key] = failures.get(cache_key, 0) + 1
                    else:
                        cache[cache_key] = interpretation
            if require_llm and interpretation is None and not selected:
                if not any(v[-1]["inputs"] == [ref(finding)] for v in s["signals"].values()):
                    skipped["awaiting_signal"] += 1
                    continue
            if selected:
                interpretation = selected["result"]
            rows, reason = extract(finding, meta, interpretation)
            if selected and len(rows) == 1:
                _, data, evidence = rows[0]
                data["keywords"] = interpretation["events"][0]["keywords"]
                rows = [(selected["signal_uid"], data, evidence)]
            if reason:
                skipped[reason] += 1
            for key, data, e in rows:
                if interpretation is None and s.get("retired_rules", {}).get(key) == ref(finding):
                    continue
                rating = s.get("source_enrichment", {}).get(key, {})
                if rating.get("finding") == ref(finding):
                    data["interest"] = e["interest"] = rating["interest"]
                if not e.get("date") and finding["uid"] in batch and isinstance(e.get("interest"), int):
                    data["interest"] = e["interest"] = min(79, e["interest"])
                pending[key] = (data, ref(finding))
                if data["category_uid"] == pilot.SCI:
                    cache = s.setdefault("science_scores", {})
                    score_key = uid("science-select-v1", finding["uid"], finding["version"])
                    if science_llm and score_key not in cache:
                        cache[score_key] = selection.assess(science_llm, finding, examples)
                    if score_key in cache:
                        e["assessment"] = cache[score_key]
                        e["score"] = sum(x["points"] for x in cache[score_key].values())
                items[key] = e

        # Derivatives citing a specific primary signal retain both independent inputs.
        primary = {u for e in items.values() if e["role"] == "primary" for u in e["urls"]}
        for key, e in items.items():
            if e["role"] == "unknown" and primary.intersection(e["cites"]):
                linked = [
                    p
                    for p in items.values()
                    if p["role"] == "primary" and set(p["urls"]).intersection(e["cites"])
                ]
                if any(corpora.compare(e, p) for p in linked):
                    e["role"] = "reprint"
            if e["role"] == "reprint":
                e["primary_refs"] = sorted(primary.intersection(e["cites"]))
            pending[key][0]["source_role"] = e["role"]
            matches[key] = {k: idx.matches(e, published=k == "published") for k, idx in indices.items()}
        for key, (data, source_ref) in pending.items():
            version(s["signals"], key, dict(data=data, inputs=[source_ref]), actor, 2)
        primary_by_url = defaultdict(list)
        for key, e in items.items():
            if e["role"] == "primary":
                for address in e["urls"]:
                    primary_by_url[address].append(ref(s["signals"][key][-1]))
        for e in items.values():
            e["primary_signals"] = [
                r for address in e.get("primary_refs", []) for r in primary_by_url[address]
            ]
        reviewable = {k: e for k, e in items.items() if e["category"] == pilot.SCI or e.get("synopsis")}
        index = corpora.Index(reviewable)
        s["review_pairs"] = [
            [ref(s["signals"][key][-1]), ref(s["signals"][other][-1])]
            for key, e in reviewable.items()
            for other, _ in index.matches(e, review=True)
            if key < other and not corpora.compare(e, reviewable[other])
        ]
        s.update(evidence=items, matches=matches)
        consolidate(s, actor)
        return dict(
            signals=len(s["signals"]),
            active_signals=len(items),
            stories=len(s["active"]),
            corpus_sizes={k: len(v) for k, v in tables.items()},
            skipped=dict(skipped),
            corpus_hits={k: sum(bool(m[k]) for m in matches.values()) for k in tables},
        )


def edit(folder, actor, action, story, expected, members, other=None, other_version=None, operation_id=None):
    actor = str(UUID(str(actor)))
    op = str(UUID(str(operation_id))) if operation_id else str(uuid4())
    request = dict(
        action=action,
        story=story,
        expected=expected,
        members=sorted(set(members)),
        other=other,
        other_version=other_version,
        actor=actor,
    )
    with transaction(folder) as s:
        prior = s["commands"].get(op)
        if prior:
            if prior["request"] != request:
                raise ValueError("UID команды уже занят")
            return prior["result"]

        def current(k, v):
            if k not in s["active"] or s["stories"][k][-1]["version"] != v:
                raise ValueError("История изменилась: перечитайте UID и версию")
            return set(s["active"][k])

        source = current(story, expected)
        if action in ("merge", "trend"):
            if story == other or members:
                raise ValueError("Нужны две разные истории")
            selected = current(other, other_version)
            if action == "trend":
                pair = sorted((min(source), min(selected)))
                trends = s.setdefault("manual_trends", [])
                if pair not in trends:
                    trends.append(pair)
                result = ref(s["stories"][story][-1])
                s["commands"][op] = {"request": request, "result": result}
                return result
            target = story
        elif action in ("split", "detach"):
            selected = set(members)
            if not selected or not selected < source or (action == "detach" and len(selected) != 1):
                raise ValueError("Нужно собственное непустое подмножество сигналов истории")
            target = uid("manual-story", op)
        else:
            raise ValueError("Неизвестная команда")
        for m in source:
            s["pins"][m] = story
        for m in selected:
            s["pins"][m] = target
        consolidate(s, actor, {"action": action, "affected": {story, target}, "id": op})
        result = ref(s["stories"][target][-1])
        s["commands"][op] = {"request": request, "result": result}
        return result
