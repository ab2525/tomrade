import type { CSSProperties, ReactNode } from "react";
import { Icon } from "~/components/icons";
import { say } from "~/lib/dicts";
import { CELL, Cell, Working } from "../free/Cell";
import { Sessions, askOf, type SessionCard } from "../free/Sessions";
import type { Plan, Status, Variant } from "../sim";
import { clamp, ease, lerp, span } from "../time";
import { Ask, TicketCard } from "../Window";
import type { Lang } from "../words";
import { SCENE, type FeatureKey } from "./words";

/** A small scene's own box, in its own pixels; the films place and scale it. */
export const VG = { w: 880, h: 540 };
const clock = (): number => 600;
const plan = (n: number, start: Status, more: Partial<Plan> = {}): Plan => ({ key: `APP-${53 + n}`, agent: n % 2 ? "Codex" : "Claude Code", priority: 2, start, pr: 231 + n, moves: [], written: true, ...more });
/** A piece of the app drawn larger than life, where the scene wants it. */
function Put({ x, y, k = 1, w, children, style }: { x: number; y: number; k?: number; w?: number; children: ReactNode; style?: CSSProperties }) {
  return <div className="vg-put" style={{ left: x, top: y, width: w, transform: `scale(${k})`, ...style }}>{children}</div>;
}
const card = (n: number, variant: Variant, lang: Lang, title?: string) => <TicketCard plan={plan(n, "todo")} words={{ title: title ?? SCENE[lang].tickets[n], label: SCENE[lang].label }} variant={variant} t={0} lang={lang} clock={clock} age={3} />;
const pop = (u: number, at: number): number => ease.back(span(u, at, at + 0.6));
/** Watch's session bar: where it stands and how large, and where Allow is on its waiting card. */
const BAR = { x: 452, y: 8, k: 1.44, allow: [512, 356] as [number, number] };

/** Say: a sentence typed into the assistant's composer becomes a ticket, and the ticket five. */
function Say({ u, lang }: { u: number; lang: Lang }) {
  const text = SCENE[lang].idea;
  const typed = [...text].slice(0, Math.ceil(clamp(span(u, 0.2, 2.2)) * [...text].length)).join("");
  const sent = u >= 2.5;
  return (
    <>
      <Put x={30} y={26} k={1.62} w={506}>
        <div className={`ai-composer${sent ? "" : " is-typing"}`}>
          <Icon name="i-plus" size={14} />
          <div className="ai-input film-chat-input">{sent ? <span className="film-chat-hint">{say(lang, "agentPanel.messagePlaceholder")}</span> : <><span>{typed}</span><i className="film-chat-caret" /></>}</div>
          <button type="button" className="btn btn-icon"><Icon name="i-send" size={14} /></button>
        </div>
      </Put>
      {u >= 3 && u < 5 && <Put x={30} y={150} k={1.2 * pop(u, 3)} w={330} style={{ opacity: 1 - span(u, 4.5, 5) }}>{card(-1, "todo", lang, text)}</Put>}
      {[0, 1, 2, 3, 4].map((n) => (u >= 4.5 + n * 0.5 ? <Put key={n} x={30 + (n % 2) * 420} y={150 + Math.floor(n / 2) * 128} k={1.2 * pop(u, 4.5 + n * 0.5)} w={330}>{card(n, "todo", lang)}</Put> : null))}
    </>
  );
}

/** Build: an agent's lines in a terminal pane, and its ticket moving along as each one is written. */
function Build({ u, lang }: { u: number; lang: Lang }) {
  const at = [1, 2.5, 4, 5.5];
  const stage = at.filter((beat) => u >= beat).length;
  const variant: Variant = (["todo", "doing", "doing", "verifying", "done"] as const)[stage];
  const moved = [...at].reverse().find((beat) => u >= beat) ?? -9;
  return (
    <>
      <Put x={26} y={30} k={1.3}>
        <Cell lang={lang} no={1} pane={{ key: "APP-53", agent: "Claude Code", title: "" }} state={stage === 4 ? "done" : "running"} style={{ width: CELL.w, height: 190 }}>
          {SCENE[lang].lines.slice(0, stage).map((line, i) => <div className={`film-term-line${i === 3 ? " is-good" : ""}`} key={line} style={{ backgroundColor: `color-mix(in srgb, var(--accent) ${Math.round(30 * (1 - clamp((u - at[i]) / 1.2)))}%, transparent)` }}><b>{i === 3 ? "✓" : "⏺"}</b>{line.startsWith("tomrade") ? <><em>tomrade</em>{line.slice(7)}</> : line}</div>)}
        </Cell>
      </Put>
      <div className="vg-rail" style={{ left: 30, top: 318 }}>{SCENE[lang].rail.map((name, n) => <span key={name} className={n === ["todo", "doing", "verifying", "done"].indexOf(variant) ? "is-here" : undefined}>{name}</span>)}</div>
      <Put x={lerp(30, 30 + ["todo", "doing", "verifying", "done"].indexOf(variant) * 140, 1)} y={384} k={1.25 * (1 + 0.06 * Math.sin(Math.PI * span(u, moved, moved + 0.5)))} w={330} style={{ transition: "none" }}>{card(0, variant, lang)}</Put>
    </>
  );
}

/** The pane that comes to need the person in Watch, and when: it asks at 3 and is answered from its card at 5.5. */
const NEEDS = { pane: 1, at: 3, answered: 5.5 };

/**
 * Watch: two panes of the Terminal window and its session bar. One agent stops to ask; its card in the bar says what
 * it wants and carries Allow, and one click there sends it on.
 */
function Watch({ u, lang }: { u: number; lang: Lang }) {
  const needs = u >= NEEDS.at && u < NEEDS.answered;
  const k = 1.13;
  const flash = u >= NEEDS.at ? 1 - span(u, NEEDS.at, NEEDS.at + 1) : 0;
  const rows: SessionCard[] = [0, 1, 2].map((i) => ({
    key: `APP-${53 + i}`, title: SCENE[lang].tickets[i], agent: i % 2 ? "Codex" : "Claude Code", cell: i < 2 ? i + 1 : undefined, minutes: [12, 4, 7][i],
    status: i === NEEDS.pane && needs ? "wait" : "run", asks: i === NEEDS.pane ? askOf(lang, "run", "pnpm test") : undefined, flash: i === NEEDS.pane ? flash : 0,
    press: 1 - 0.08 * Math.sin(Math.PI * span(u, NEEDS.answered - 0.2, NEEDS.answered + 0.1))
  }));
  // the pointer comes to Allow on the waiting card, in the scene's own pixels
  const to = ease.inOut(span(u, 3.7, 4.9));
  return (
    <>
      {[0, 1].map((i) => {
        const asks = i === NEEDS.pane && u >= NEEDS.at;
        return (
          <Put key={i} x={14} y={8 + i * (CELL.h * k + 8)} k={k * (0.9 + 0.1 * pop(u, i * 0.25))} style={{ ["--flash" as string]: i === NEEDS.pane ? flash : 0 }}>
            <Cell lang={lang} no={i + 1} pane={{ key: `APP-${53 + i}`, agent: i % 2 ? "Codex" : "Claude Code", title: "" }} state={i === NEEDS.pane && needs ? "needs" : "running"} style={{ width: CELL.w, height: CELL.h }}>
              {asks ? (
                <>
                  <div className="film-term-line"><b>⏺</b>pnpm install</div>
                  <div className="film-term-line is-typed">{SCENE[lang].prompt}{u >= NEEDS.answered ? " y" : ""}</div>
                  {u >= 5.8 && <Working lang={lang} t={u} from={5.8} pace={0.5} shift={2} most={4} />}
                </>
              ) : <Working lang={lang} t={u} from={-3 + i * 0.4} pace={0.55 + i * 0.1} shift={i * 3} />}
            </Cell>
          </Put>
        );
      })}
      <Put x={BAR.x} y={BAR.y} k={BAR.k * (0.9 + 0.1 * pop(u, 0.5))}><Sessions lang={lang} rows={rows} /></Put>
      {u >= 3.7 && u < NEEDS.answered + 0.5 && <i className="vg-pointer" style={{ left: lerp(760, BAR.allow[0], to), top: lerp(540, BAR.allow[1], to), opacity: 1 - span(u, NEEDS.answered + 0.2, NEEDS.answered + 0.5) }} />}
    </>
  );
}

/** Ask: one ticket waits with a question; a choice and a click, and it is at work again. */
function AskScene({ u, lang }: { u: number; lang: Lang }) {
  const answered = u >= 5;
  return (
    <>
      <Put x={30} y={50} k={1.36 * pop(u, 0.2)} w={330}>{card(2, answered ? "doing" : "waiting", lang)}</Put>
      {u >= 1 && <div className="vg-put" style={{ left: 250, top: 230, transform: "scale(1.72)" }}><Ask lang={lang} question={SCENE[lang].question} show={pop(u, 1) * (1 - ease.in(span(u, 5.1, 5.5)))} picked={u >= 3.5} x={0} y={0} /></div>}
      {answered && <b className="vg-stamp" style={{ left: 560, top: 60, transform: `scale(${pop(u, 5)}) rotate(-8deg)` }}>✓</b>}
      {u >= 2.4 && u < 5.6 && <i className="vg-pointer" style={{ left: lerp(700, u >= 4.2 ? 350 : 330, ease.inOut(span(u, 2.4, 3.4))), top: lerp(520, u >= 4.2 ? lerp(402, 468, ease.inOut(span(u, 4.2, 4.9))) : 402, ease.inOut(span(u, 2.4, 3.4))) }} />}
    </>
  );
}

/** Undo: the assistant's reply with its run footer; one click on Revert, and five tickets are one again. */
function Undo({ u, lang }: { u: number; lang: Lang }) {
  const reverted = u >= 4;
  const back = ease.inOut(span(u, 4, 5));
  return (
    <>
      <Put x={30} y={28} k={1.5} w={380}>
        <div className="turn turn-ai">
          <div className="turn-mark"><span className="prov-tick" style={{ height: 12 }} /></div>
          <div className="turn-body">
            <p>{SCENE[lang].reply}</p>
            <div className="run-wrap"><div className="run-foot">
              {reverted ? <span className="rf-note">{say(lang, "agentPanel.revertedPlain")}</span> : <><span className="rf-note">{say(lang, "agentPanel.changedMany", { n: 6 })}</span><button type="button" className="btn btn-ghost rf-btn"><Icon name="i-undo" size={12} /> {say(lang, "agentPanel.revert")}</button></>}
            </div></div>
          </div>
        </div>
      </Put>
      {[0, 1, 2, 3, 4].map((n) => <Put key={n} x={30 + lerp((n % 3) * 284, 0, back)} y={lerp(280 + Math.floor(n / 3) * 122, 290, back)} k={lerp(0.84, n ? 0.84 : 1.3, back)} w={330} style={{ opacity: n ? 1 - back : 1, zIndex: 5 - n }}>{card(n, "todo", lang, n === 0 && back > 0.5 ? SCENE[lang].idea : undefined)}</Put>)}
      {u >= 2.6 && u < 4.8 && <i className="vg-pointer" style={{ left: lerp(760, 316, ease.inOut(span(u, 2.6, 3.7))), top: lerp(500, 196, ease.inOut(span(u, 2.6, 3.7))) }} />}
    </>
  );
}

/**
 * Night's graph, in the scene's own pixels: where each ticket's card starts and the middle of its row, what waits on
 * what, and the beats each is started at, has its pull request up at and is merged at. None starts before what it
 * waits on is merged, and two run at once.
 */
const NIGHT = {
  k: 0.84,
  w: 292,
  spot: [[12, 216], [317, 112], [317, 320], [622, 66], [622, 366]] as [number, number][],
  deps: [[0, 1], [0, 2], [1, 3], [2, 4]] as [number, number][],
  run: [[0.7, 1.5, 2.2], [2.2, 3.1, 3.8], [2.4, 3.5, 4.3], [3.8, 4.7, 5.4], [4.3, 5.3, 6]] as [number, number, number][]
};
/** The blocker's status colours its arrow, and a settled one is dashed (workspace/graphLook.ts). */
const EDGE: Record<Status, string> = { todo: "var(--meta)", doing: "var(--accent-light)", verifying: "var(--accent-light)", done: "var(--border)" };
const nightStatus = (n: number, u: number): Status => (["todo", "doing", "verifying", "done"] as const)[NIGHT.run[n].filter((at) => u >= at).length];
const bezier = (u: number, a: number, b: number, c: number, d: number): number => (1 - u) ** 3 * a + 3 * (1 - u) ** 2 * u * b + 3 * (1 - u) * u ** 2 * c + u ** 3 * d;

/** Night: the dependency graph as the app draws it, worked through from left to right while the clock runs to morning. */
function Night({ u, lang }: { u: number; lang: Lang }) {
  const { k, w, spot, deps, run } = NIGHT;
  const hours = (23 + clamp(span(u, 1, 7)) * 8) % 24;
  const merged = run.filter(([, , at]) => u >= at).length;
  return (
    <>
      <svg className="vg-edges" width={VG.w} height={VG.h} aria-hidden="true">
        {deps.map(([a, b]) => {
          const p = { x: spot[a][0] + w * k + 5, y: spot[a][1] };
          const q = { x: spot[b][0] - 5, y: spot[b][1] };
          const mid = (p.x + q.x) / 2;
          const at = (v: number) => ({ cx: bezier(v, p.x, mid, mid, q.x), cy: bezier(v, p.y, p.y, q.y, q.y) });
          const status = nightStatus(a, u);
          const stroke = EDGE[status];
          // The merge hands the work on: one bright dot runs the arrow, and the next ticket starts.
          const handed = span(u, run[a][2] - 0.1, run[a][2] + 0.5);
          return (
            <g key={`${a}-${b}`}>
              <path d={`M${p.x},${p.y} C${mid},${p.y} ${mid},${q.y} ${q.x},${q.y}`} fill="none" style={{ stroke, strokeWidth: 2.5, strokeDasharray: status === "done" ? "6 5" : undefined }} />
              <path d={`M${q.x - 12},${q.y - 6} L${q.x},${q.y} L${q.x - 12},${q.y + 6} Z`} style={{ fill: stroke }} />
              {status !== "done" && <circle r={4.5} {...at((u * 0.9) % 1)} style={{ fill: stroke }} />}
              {handed > 0 && handed < 1 && <circle r={7} {...at(ease.inOut(handed))} style={{ fill: "var(--success)" }} />}
            </g>
          );
        })}
      </svg>
      {spot.map(([x, y], n) => {
        const moved = [...run[n]].reverse().find((at) => u >= at) ?? -9;
        const lit = 1 - span(u, moved, moved + 0.9);
        const bump = Math.sin(Math.PI * span(u, moved, moved + 0.5));
        return (
          <div className="film-node is-lit" key={n} style={{ left: x + (w * k - w) / 2, top: y, width: w, transform: `translate3d(0, -50%, 0) scale(${k * (1 + 0.07 * bump)})`, ["--lit" as string]: lit }}>
            {card(n, nightStatus(n, u), lang)}
          </div>
        );
      })}
      <div className="vg-clock"><Icon name={hours >= 6 && hours < 12 ? "i-sun" : "i-moon"} size={34} /><span className="num">{String(Math.floor(hours)).padStart(2, "0")}:00</span></div>
      <div className="vg-count num">{SCENE[lang].merged} {merged}/{run.length}</div>
    </>
  );
}

const SCENES: Record<FeatureKey, (props: { u: number; lang: Lang }) => ReactNode> = { say: Say, build: Build, watch: Watch, ask: AskScene, undo: Undo, night: Night };

/** One of the six small scenes, u beats into its eight. Each is the app's own pieces, drawn in the theme around it. */
export function Vignette({ id, u, lang, style, className }: { id: FeatureKey; u: number; lang: Lang; style?: CSSProperties; className?: string }) {
  const Scene = SCENES[id];
  return <div className={`vg${className ? ` ${className}` : ""}`} style={{ width: VG.w, height: VG.h, ...style }}><Scene u={u} lang={lang} /></div>;
}
