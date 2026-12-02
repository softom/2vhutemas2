import {
  type CSSProperties,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { openWidgetDialog } from "../widgetModes";
import { mountWidgetChrome } from "../widgetChrome";
import "./newsSelection.css";
import { request } from "../api";

const api = "/news-robot/selection";
const science = "a3d47d57-d5e8-5adc-86c9-0b6a53b42a9a";
const shelves = [
  "Архитектурная наука и технологии",
  "Теория, история архитектуры и градостроительства",
  "Искусствоведение и визуальная культура",
  "Российская архитектурная наука",
];
const actions = { dossier: "В досье", watch: "Наблюдать", reject: "Отклонить" };
type Action = keyof typeof actions;
type Vote = "unrated" | "yes" | "no";
interface Story {
  uid: string;
  version: number;
  data: {
    category_uid: string;
    summary: string;
    arguments: { uid: string; text: string }[];
  };
}
interface Event {
  operation_uid:string;
  version: number;
  actor_uid: string;
  at: string;
  inputs: { version: number }[];
  data: {
    action: Action;
    reason: string;
    revisit_when: string | null;
    to_catalog: boolean;
    votes: { argument_uid: string; vote: Vote }[];
    evidence_snapshot: string[];
    budget_kopecks: number;
  };
}
interface Row {
  recommended?: boolean;
  synopsis?: string;
  story: Story;
  history: Event[];
  sources: {
    signalUid: string;
    title: string;
    access: string;
    urls: string[];
    score?: number;
    language?: string;
    science?: { shelf: string; is_oa: boolean | null };
  }[];
}
interface Feed {
  queueReady: boolean;
  categories: { id: string; short_title: string; color: string }[];
  rows: Row[];
}
function Card(
  { row, color, reload }: {
    row: Row;
    color?: string;
    reload: () => Promise<void>;
  },
) {
  const last = row.history.at(-1), { story } = row;
  const [action, choose] = useState<Action | "">(last?.data.action ?? "");
  const [reason, why] = useState(last?.data.reason ?? ""),
    [when, revisit] = useState(last?.data.revisit_when ?? "");
  const [catalog, send] = useState(last?.data.to_catalog ?? false);
  const [budget, setBudget] = useState(last?.data.budget_kopecks ?? 0);
  const [votes, vote] = useState<Record<string, Vote>>(
    Object.fromEntries(
      (last?.inputs[0].version === story.version ? last.data.votes : []).map(
        (v) => [v.argument_uid, v.vote],
      ),
    ),
  );
  const [error, fail] = useState(""), [busy, working] = useState(false);
  const profile = useId(), host = useRef<HTMLElement>(null);
  const [popup, showPopup] = useState<HTMLElement | null>(null);
  const pending = useRef<{ payload: string; uid: string } | null>(null);
  useEffect(() => {
    if (host.current) mountWidgetChrome(host.current);
  }, []);
  const content = (
    <>
      <ul>
        {row.sources.map((s, i) => (
          <li key={i}>
            <a href={"/robot/pipeline/signals?uid="+encodeURIComponent(s.signalUid)}>{s.title}</a> · {s.science?.shelf}{" "}
            {s.science?.is_oa === true ? "· OA" : ""} · {s.access === "full"
              ? "Полный текст"
              : s.access === "abstract_only"
              ? "Аннотация"
              : "Текст недоступен"}{" "}
            {s.urls.filter((u) => /^https?:\/\//i.test(u)).map((u) => (
              <a key={u} href={u}>Источник</a>
            ))}
          </li>
        ))}
      </ul>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          working(true);
          fail("");
          try {
            const decision = {
              budget_kopecks: action === "dossier" ? budget : 0,
              version: story.version,
              previous: row.history.length,
              action,
              reason,
              revisit_when: when,
              to_catalog: catalog,
              votes: story.data.arguments.map((a) => ({
                argument_uid: a.uid,
                vote: votes[a.uid] ?? "unrated",
              })),
            };
            const payload = JSON.stringify(decision);
            if (pending.current?.payload !== payload) {
              pending.current = {
                payload,
                uid: crypto.randomUUID(),
              };
            }
            await request(api + "/" + story.uid, {
              method: "POST",
              body: JSON.stringify({
                ...decision,
                operation_uid: pending.current.uid,
              }),
            });
            popup?.closest("dialog")?.close();
            await reload();
          } catch (e) {
            fail(String(e));
          } finally {
            working(false);
          }
        }}
      >
        <fieldset>
          <legend>Оценка доводов</legend>
          {story.data.arguments.length === 0 && "Доводов пока нет."}
          {story.data.arguments.map((a) => (
            <label key={a.uid}>
              {a.text}{" "}
              <select
                value={votes[a.uid] ?? "unrated"}
                onChange={(e) =>
                  vote({ ...votes, [a.uid]: e.target.value as Vote })}
              >
                <option value="unrated">Без оценки</option>
                <option value="yes">Согласен</option>
                <option value="no">Не согласен</option>
              </select>
            </label>
          ))}
        </fieldset>
        <label>
          Действие{" "}
          <select
            required
            value={action}
            onChange={(e) => choose(e.target.value as Action)}
          >
            <option value="">Выбрать</option>
            {Object.entries(actions).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>
        <label>
          Обоснование{" "}
          <textarea
            required
            value={reason}
            onChange={(e) => why(e.target.value)}
          />
        </label>
        {action === "dossier" && <label>Лимит добора, коп. <input type="number" min="0" step="1" value={budget} onChange={e => setBudget(Number(e.target.value))}/></label>}
        {action === "watch" && (
          <label>
            Когда пересмотреть{" "}
            <input
              required
              value={when}
              onChange={(e) => revisit(e.target.value)}
            />
          </label>
        )}
        <label>
          <input
            type="checkbox"
            checked={catalog}
            onChange={(e) => send(e.target.checked)}
          />{" "}
          Отметить для каталога
        </label>
        <button disabled={busy}>Сохранить решение</button>
        {error && <p role="alert">{error}</p>}
      </form>
      {last?.data.to_catalog && (
        <Link to={"/entity-intake/new?story=selection:" + story.uid}>
          Открыть в Блоке 5
        </Link>
      )}
    </>
  );
  return (
    <article
      className="nsel-card"
      ref={host}
      style={{ "--category-color": color } as CSSProperties}
    >
      <header>
        {row.recommended && <strong>Рекомендовано редактором · </strong>}<strong>{story.data.summary}</strong> ·{" "}
        {last ? actions[last.data.action] : "Ожидает выбора"}{" "}
        {row.sources.some((s) => s.score != null) && (
          <span>{Math.max(...row.sources.map((s) => s.score ?? 0))}/100</span>
        )}{" "}
        <button
          hidden
          data-widget-profile-toggle
          data-widget-profile-target={profile}
        >
          Карточка
        </button>
        <button
          onClick={(e) => {
            const dlg = openWidgetDialog(
              '<div class="nsel-popup"></div>',
              story.data.summary,
              e.currentTarget,
            );
            showPopup(dlg.querySelector<HTMLElement>(".nsel-popup"));
            dlg.addEventListener("close", () => showPopup(null), {
              once: true,
            });
          }}
        >
          В отдельном окне
        </button>
      </header>
      {row.synopsis && <p>{row.synopsis}</p>}
      <details id={profile}>
        <summary>Карточка</summary>
        {!popup && content}
      </details>
      {popup && createPortal(
        <>
          <h2>{story.data.summary}</h2>
          {content}
        </>,
        popup,
      )}
    </article>
  );
}
export default function NewsSelection({ allowed }: { allowed: boolean }) {
  const [feed, set] = useState<Feed>(),
    [journal, history] = useState<{ story: Story; event: Event }[]>([]),
    [error, fail] = useState("");
  const [cat, category] = useState(""),
    [shelf, choose] = useState(""),
    [access, filter] = useState("");
  const reload = useCallback(async () => {
    const [f, h] = await Promise.all([
      request<Feed>(api),
      request<typeof journal>(api + "/history"),
    ]);
    set(f);
    history(h);
    fail("");
  }, []);
  useEffect(() => {
    if (allowed) reload().catch((e) => fail(String(e)));
  }, [allowed, reload]);
  const [lang, language] = useState(""), [minimum, threshold] = useState("");
  if (!allowed) return <p>Для выбора новостей нужны права редактора.</p>;
  const rows = feed?.rows.filter((r) =>
    (!cat || r.story.data.category_uid === cat) &&
    (cat !== science ||
      r.sources.some((s) =>
        (!lang || (s.language ?? "unknown") === lang) &&
        (!minimum || (s.score ?? -1) >= Number(minimum)) &&
        (!shelf || s.science?.shelf === shelf) &&
        (!access ||
          (access === "oa" ? s.science?.is_oa === true : s.access === access))
      ))
  );
  return (
    <section className="robot">
      <h1>Выбор новостей</h1>
      <nav aria-label="Категории">
        <button aria-pressed={!cat} onClick={() => category("")}>
          Все категории
        </button>
        {feed?.categories.map((c) => (
          <button
            key={c.id}
            aria-pressed={cat === c.id}
            onClick={() => category(c.id)}
          >
            {c.short_title}
          </button>
        ))}
      </nav>
      {cat === science && (
        <>
          <label>
            Полка{" "}
            <select value={shelf} onChange={(e) => choose(e.target.value)}>
              <option value="">Все полки</option>
              {shelves.map((s) => <option key={s}>{s}</option>)}
            </select>
          </label>
          <label>
            Доступ{" "}
            <select value={access} onChange={(e) => filter(e.target.value)}>
              <option value="">Любой</option>
              <option value="oa">OA</option>
              <option value="abstract_only">По аннотации</option>
              <option value="full">Получен полный текст</option>
            </select>
          </label>
          <label>
            Язык{" "}
            <select value={lang} onChange={(e) => language(e.target.value)}>
              <option value="">Все</option>
              {[
                ...new Set(
                  feed?.rows.filter((r) =>
                    r.story.data.category_uid === science
                  ).flatMap((r) =>
                    r.sources.map((s) => s.language ?? "unknown")
                  ),
                ),
              ].map((l) => (
                <option key={l} value={l}>
                  {l === "unknown" ? "Не указан" : l}
                </option>
              ))}
            </select>
          </label>
          <label>
            Оценка от{" "}
            <input
              type="number"
              min="0"
              max="100"
              value={minimum}
              onChange={(e) => threshold(e.target.value)}
            />
          </label>
        </>
      )}
      {error && <p role="alert">Ошибка загрузки очереди. <button onClick={() => reload().catch(e => fail(String(e)))}>Повторить</button></p>}
      {!feed && !error && <p>Загрузка…</p>}
      {!error && feed && rows?.length === 0 && <p>{feed.queueReady === false
        ? "Очередь ещё не сформирована."
        : cat ? "Историй по этим фильтрам нет." : "В очереди пока нет историй."}</p>}
      {rows?.map((r) => (
        <Card
          key={[r.story.uid, r.story.version, r.history.length].join("/")}
          row={r}
          color={feed?.categories.find((c) =>
            c.id === r.story.data.category_uid
          )?.color}
          reload={reload}
        />
      ))}
      <details>
        <summary>Память решений ({journal.length})</summary>
        {journal.map(({ story, event }) => (
          <article key={story.uid + "/" + event.version}>
            <h3>{story.data.summary}</h3>
            {event.data.action==="dossier"&&<Link to={"/robot/dossier/"+event.operation_uid}>Досье и Анализ редактора</Link>}
            <p>
              {actions[event.data.action]} · {event.data.reason} ·{" "}
              {event.data.revisit_when} · {event.at} · {event.actor_uid}
            </p>
            {event.data.votes.map((v) => (
              <p key={v.argument_uid}>
                {story.data.arguments.find((a) => a.uid === v.argument_uid)
                  ?.text} · {v.vote}
              </p>
            ))}
            <details>
              <summary>Основания решения</summary>
              {event.data.evidence_snapshot.map((s) => <p key={s}>{s}</p>)}
            </details>
          </article>
        ))}
      </details>
    </section>
  );
}
