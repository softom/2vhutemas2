import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { request } from "../api";

interface Claim {
  uid: string;
  text: string;
  evidence_uids: string[];
}
interface Evidence {
  uid: string;
  url: string;
  locator: string;
  access: string;
  role: string;
}
interface Version<T> {
  uid: string;
  version: number;
  data: T;
}
interface View {
  bundle: {
    record: Version<
      {
        current_status?: {state:string;title?:string;date?:string;url?:string;candidates?:{title:string;date:string;url:string}[]};
        source_signals?: {uid:string;version:number;title:string;findings:{uid:string;version:number;url?:string}[]}[];
        claims: Claim[];
        evidence: Evidence[];
        questions: string[];
        gaps: string[];
        archive_uids: number[];
      }
    >;
    claim_map: { claim_uid: string; evidence_uid: string; role: string }[];
  };
  analyses: Version<
    { angle: string; opinion: string | null; outcome: string; notes: string[]; claims: string[] }
  >[];
  news: Version<{ title: string; entity_uid: number; revision_uid: string; review: string }>[];
  history: Version<{ status: string; slot_at: string }>[];
  slot: string;
  writing_budget?: number;
}
interface Preview {
  title: string;
  revision: string;
  token: string;
  body: {
    content: ({ type: "text"; text: string } | {
      type: "link";
      href: string;
      content: { text: string }[];
    })[];
  }[];
  links: {
    id: string;
    title: string;
    other: string;
    asset: string | null;
    caption: unknown;
    files: unknown;
    credit: Record<string, string> | null;
  }[];
}
export default function NewsAnalysis(
  { allowed, publisher }: { allowed: boolean; publisher: boolean },
) {
  const { order } = useParams(), path = "/news-robot/editor/" + order;
  const [view, set] = useState<View>(),
    [preview, show] = useState<Preview>(),
    [error, fail] = useState(""),
    [busy, work] = useState(false);
  const [angle, frame] = useState(""),
    [opinion, comment] = useState(""),
    [notes, note] = useState(""),
    [claims, select] = useState<string[]>([]),
    [outcome, decide] = useState("write");
  const [slot, time] = useState(""), [dirty, edit] = useState(false);
  const pending = useRef<{ payload: string; op: string } | null>(null);
  const [source, sourceUrl] = useState(""),
    [pdf, setPdf] = useState(""),
    [budget, setBudget] = useState(0);
  const load = useCallback(async () => {
    const v = await request<View>(path);
    set(v);
    setBudget(v.writing_budget ?? 0);
    const a = v.analyses.at(-1)?.data;
    frame(a?.angle ?? "");
    comment(a?.opinion ?? "");
    note(a?.notes.join("\n") ?? "");
    select(a?.claims ?? []);
    decide(a?.outcome ?? "write");
    time(v.slot || new Date(Date.now() + 86400000).toISOString().slice(0, 10) + "T09:30");
    edit(false);
  }, [path]);
  useEffect(() => {
    set(undefined);
    show(undefined);
    if (allowed) load().catch((e) => fail(String(e)));
  }, [allowed, load]);
  if (!allowed) return <p>Нужны права редактора.</p>;
  if (!view) return <p>{error || "Загружаем Досье…"}</p>;
  const d = view.bundle.record,
    a = view.analyses.at(-1),
    n = view.news.at(-1),
    s = view.history.at(-1);
  async function act(action: string, extra: Record<string, unknown> = {}) {
    work(true);
    fail("");
    try {
      const fields = {
        dossier_version: d.version,
        analysis_version: a?.version ?? 0,
        news_version: n?.version ?? 0,
        ...extra,
      };
      const payload = JSON.stringify([path, action, fields]);
      if (pending.current?.payload !== payload) {
        pending.current = { payload, op: crypto.randomUUID() };
      }
      const result = await request<Preview>(path + "/" + action, {
        method: "POST",
        body: JSON.stringify({ ...fields, operation_uid: pending.current.op }),
      });
      if (action === "preview") show(result);
      else {
        show(undefined);
        await load();
      }
      pending.current = null;
    } catch (e) {
      fail(String(e));
    } finally {
      work(false);
    }
  }
  return (
    <main className="robot">
      <Link to="/robot/selection">← К выбору новостей</Link>
      <h1>Досье и Анализ редактора</h1>
      {d.data.current_status && <section><h2>Актуальность события</h2>
        {d.data.current_status.state==="updated" ? <p>Обновление · {d.data.current_status.date} · <a href={d.data.current_status.url}>{d.data.current_status.title}</a></p> :
          <><p>Более позднее изменение статуса не подтверждено.</p>{d.data.current_status.candidates?.map(p=><p key={p.url}>{p.date} · <a href={p.url}>{p.title}</a></p>)}</>}
      </section>}
      {!!d.data.source_signals?.length && <section>
        <h2>Сигналы истории ({d.data.source_signals.length})</h2>
        <ul>{d.data.source_signals.map(signal=><li key={signal.uid}>
          <a href={"/robot/pipeline/signals?uid="+encodeURIComponent(signal.uid)}>{signal.title}</a>
          {signal.findings.map(f=><span key={f.uid+"-"+f.version}> · <a href={"/robot/pipeline/findings?uid="+encodeURIComponent(f.uid)+"&version="+f.version}>Находка, версия {f.version}</a>
            {f.url && /^https?:\/\//i.test(f.url) && <> · <a href={f.url}>Исходная публикация</a></>}</span>)}
        </li>)}</ul>
      </section>}
      <button
        disabled={dirty || busy}
        onClick={() => {
          show(undefined);
          load().catch((e) => fail(String(e)));
        }}
      >
        Обновить Досье
      </button>
      <p>Досье · версия {d.version}</p>
      <details>
        <summary>Источники и архив Вх²</summary>
        {d.data.evidence.map((e) => (
          <p key={e.uid}>
            <a href={e.url}>{e.locator}</a> · {e.role} · {e.access} ·{" "}
            <Link to={"/entity-intake/new?story=dossier:" + order + ":" + e.uid}>
              Передать в каталог
            </Link>
          </p>
        ))}
        {d.data.archive_uids.map((id) => <Link key={id} to={"/entities/" + id}>Запись №{id}</Link>)}
      </details>
      <details>
        <summary>Пробелы и вопросы</summary>
        <ul>{[...d.data.gaps, ...d.data.questions].map((x, i) => <li key={i}>{x}</li>)}</ul>
      </details>
      <fieldset
        disabled={busy || s?.data.status === "scheduled"}
        onChange={() => {
          edit(true);
          show(undefined);
        }}
      >
        <legend>Анализ редактора</legend>
        <label>
          Ракурс <input value={angle} onChange={(e) => frame(e.target.value)} />
        </label>
        <p>Выберите подтверждённые утверждения в порядке изложения.</p>
        {d.data.claims.map((c) => (
          <div key={c.uid}>
            <label>
              <input
                type="checkbox"
                checked={claims.includes(c.uid)}
                onChange={(e) =>
                  select(e.target.checked ? [...claims, c.uid] : claims.filter((x) => x !== c.uid))}
              />
              {claims.includes(c.uid) ? (claims.indexOf(c.uid) + 1) + ". " : ""}
              {c.text}
            </label>
            <small>
              {view.bundle.claim_map.filter((x) => x.claim_uid === c.uid).map((edge, i) => {
                const ev = d.data.evidence.find((e) => e.uid === edge.evidence_uid);
                return ev ? <a key={i} href={ev.url}>{edge.role} · {ev.locator}</a> : null;
              })}
            </small>
          </div>
        ))}
        <label>
          Мнение редакции <textarea value={opinion} onChange={(e) => comment(e.target.value)} />
        </label>
        <label>
          Заметки и источники для добора{" "}
          <textarea value={notes} onChange={(e) => note(e.target.value)} />
        </label>
        <label>
          Решение{" "}
          <select value={outcome} onChange={(e) => decide(e.target.value)}>
            <option value="write">Писать</option>
            <option value="collect_more">Вернуть на добор</option>
            <option value="hold">Оставить в работе</option>
          </select>
        </label>
        {outcome === "collect_more" && (
          <>
            <label>
              URL дополнительного источника{" "}
              <input type="url" value={source} onChange={(e) => sourceUrl(e.target.value)} />
            </label>
            <label>
              Копия PDF до 5 МБ{" "}
              <input
                type="file"
                accept="application/pdf"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) {
                    setPdf("");
                    return;
                  }
                  if (file.size > 5_000_000) {
                    fail("PDF больше 5 МБ");
                    setPdf("");
                    return;
                  }
                  const reader = new FileReader();
                  reader.onload = () => setPdf(String(reader.result).split(",")[1]);
                  reader.readAsDataURL(file);
                }}
              />
            </label>
          </>
        )}
        {outcome === "write" && (
          <label>
            Лимит письма и сверки, коп. (0 — сборка из подтверждённых фрагментов){" "}
            <input
              type="number"
              min="0"
              value={budget}
              onChange={(e) => setBudget(Number(e.target.value))}
            />
          </label>
        )}
        <button
          disabled={!angle.trim()}
          onClick={() =>
            act("analyse", {
              angle,
              opinion,
              outcome,
              claims,
              writing_budget: outcome === "write" ? budget : 0,
              source_url: outcome === "collect_more" ? source : "",
              pdf: outcome === "collect_more" ? pdf : "",
              notes: notes.split("\n").map((s) => s.trim()).filter(Boolean),
            })}
        >
          Сохранить анализ
        </button>
      </fieldset>
      {a?.data.outcome === "write" && (
        <section>
          <h2>Редакция новости</h2>
          <label>
            Слот по Москве{" "}
            <input type="datetime-local" value={slot} onChange={(e) => time(e.target.value)} />
          </label>
          <button
            disabled={busy || dirty || s?.data.status === "scheduled"}
            onClick={() => act("generate", { slot })}
          >
            {n ? "Сформировать следующую редакцию" : "Сформировать и сверить"}
          </button>
        </section>
      )}
      {n && (
        <>
          <p>
            {n.data.title} · <Link to={"/entities/" + n.data.entity_uid}>Карточка новости</Link>
          </p>
          <button
            disabled={busy || dirty || s?.data.status === "scheduled"}
            onClick={() => act("manual")}
          >
            Сверить ручную правку карточки
          </button>
          <button disabled={busy || dirty} onClick={() => act("preview")}>
            Просмотреть точную редакцию
          </button>
        </>
      )}
      {preview && (
        <article>
          <h2>{preview.title}</h2>
          {preview.body.map((block, i) => (
            <p key={i}>
              {block.content.map((part, j) =>
                part.type === "link"
                  ? <a key={j} href={part.href}>{part.content.map((t) => t.text).join("")}</a>
                  : part.text
              )}
            </p>
          ))}
          <h3>Медиа, подписи и связи ({preview.links.length})</h3>
          {preview.links.map((l) => (
            <p key={l.id}>
              <Link to={"/entities/" + l.other}>{l.title}</Link> {JSON.stringify(l.caption)}{" "}
              {l.asset && (
                <>
                  <img src={"/api/v1/media/" + l.asset + "/file?variant=thumbnail"} alt={l.title} />
                  {Object.values(l.credit ?? {}).filter(Boolean).join(" · ")}
                </>
              )}
            </p>
          ))}
          <p>Версия БД {preview.revision}</p>
          <button
            disabled={!publisher || busy || dirty || s?.data.status === "scheduled"}
            onClick={() => act("approve", { token: preview.token })}
          >
            Утвердить просмотренную редакцию
          </button>
        </article>
      )}
      {publisher && n?.data.review === "approved" && !dirty && (
        <button
          disabled={busy}
          onClick={() => act(s?.data.status === "scheduled" ? "withdraw" : "queue")}
        >
          {s?.data.status === "scheduled"
            ? "Снять со Стека"
            : "Поставить просмотренную редакцию в Стек"}
        </button>
      )}
      {s && (
        <p>
          Состояние Стека ·{" "}
          {({ scheduled: "запланировано", withdrawn: "снято", published: "выпущено" } as Record<
            string,
            string
          >)[s.data.status]} · {s.data.slot_at}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </main>
  );
}
