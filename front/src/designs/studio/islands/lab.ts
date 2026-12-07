/**
 * The scoring lab — the vanilla port of `EngineLab.tsx`.
 *
 * The original held the input in React state and re-rendered. The design pack
 * server-renders the worked example's output and the controls; the island reads
 * the controls back out of the DOM and recomputes through the same pure
 * `score()`. Labels are content and stay in the markup; the island only writes
 * numbers (and the two capped markers), so nothing it does can change the copy.
 *
 * The scoring model is `engine-model.ts`, the source's own file — the same one
 * the pack's `constants.ts` was copied from, so the lab and the printed example
 * cannot disagree.
 *
 * See `README.md` for the exact attributes and JSON shape.
 */
import {
  INTENT_MULTIPLIER,
  LEG_COMPLETENESS,
  RELEVANCE_BY_SOURCE,
  WORKED_EXAMPLE,
  score,
  type Intent,
  type ScoreInput,
} from "./engine-model";

const SLIDER_KEYS = ["monthlySearches", "currentPosition", "targetPosition", "winChance", "freshness"] as const;
type SliderKey = (typeof SLIDER_KEYS)[number];

const CHOICE_DEFS: { key: "intent" | "value" | "relevance" | "completeness"; options: readonly string[] }[] = [
  { key: "intent", options: Object.keys(INTENT_MULTIPLIER) },
  { key: "value", options: ["declared", "estimated", "unknown"] },
  { key: "relevance", options: Object.keys(RELEVANCE_BY_SOURCE) },
  { key: "completeness", options: Object.keys(LEG_COMPLETENESS) },
];

const BAR_KEYS = ["clicks", "money", "log", "factor"] as const;

type LabCopy = { score?: string; capped?: string; cappedNote?: string };

function format(value: number, digits = 2) {
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function displayFor(key: SliderKey, value: number): string {
  if (key === "monthlySearches") return value.toLocaleString("en-US");
  if (key === "currentPosition") return format(value, 1);
  if (key === "winChance") return `${Math.round(value * 100)}%`;
  if (key === "freshness") return format(value, 2);
  return String(value);
}

export function mountLab(root: HTMLElement): void {
  let copy: LabCopy = {};
  const dataEl = root.querySelector<HTMLScriptElement>("[data-studio-lab]");
  if (dataEl?.textContent) {
    try {
      copy = (JSON.parse(dataEl.textContent) as { copy?: LabCopy }).copy ?? {};
    } catch {
      copy = {};
    }
  }

  /* ── the controls ── */
  const sliders = new Map<SliderKey, HTMLInputElement>();
  const explicitSliders = [...root.querySelectorAll<HTMLInputElement>("[data-lab-input]")];
  if (explicitSliders.length) {
    for (const input of explicitSliders) {
      const key = input.dataset.labInput as SliderKey | undefined;
      if (key) sliders.set(key, input);
    }
  } else {
    const inputs = [...root.querySelectorAll<HTMLInputElement>(".lab-slider input[type='range']")];
    SLIDER_KEYS.forEach((key, i) => {
      if (inputs[i]) sliders.set(key, inputs[i]!);
    });
  }

  const groups = CHOICE_DEFS.map((def) => {
    const explicit = root.querySelector<HTMLElement>(`[data-lab-choice="${def.key}"]`);
    const element = explicit ?? [...root.querySelectorAll<HTMLElement>(".lab-choice")][CHOICE_DEFS.indexOf(def)];
    const buttons = element ? [...element.querySelectorAll<HTMLElement>("button[data-lab-option], button")] : [];
    return { ...def, element: element ?? null, buttons };
  });

  const readChoices = () => {
    const read = <T extends string>(key: string, fallback: T): T => {
      const group = groups.find((entry) => entry.key === key);
      if (!group) return fallback;
      const index = group.buttons.findIndex((button) => button.getAttribute("aria-pressed") === "true");
      return (group.options[index] as T | undefined) ?? fallback;
    };
    return {
      intent: read("intent", WORKED_EXAMPLE.intent),
      value: read("value", WORKED_EXAMPLE.value),
      relevance: read("relevance", WORKED_EXAMPLE.relevance),
      completeness: read("completeness", WORKED_EXAMPLE.completeness),
    };
  };

  const readInput = (): ScoreInput => {
    const input: ScoreInput = { ...WORKED_EXAMPLE, ...readChoices() };
    for (const [key, element] of sliders) {
      const value = Number(element.value);
      if (Number.isFinite(value)) input[key] = value;
    }
    return input;
  };

  const setControls = (input: ScoreInput) => {
    for (const [key, element] of sliders) {
      element.value = String(input[key]);
      const display = element.closest("label")?.querySelector("b");
      if (display) display.textContent = displayFor(key, input[key]);
    }
    for (const group of groups) {
      const current = input[group.key as keyof ScoreInput] as string;
      group.buttons.forEach((button, index) => {
        button.setAttribute("aria-pressed", String(group.options[index] === current));
      });
    }
  };

  /* ── the readout ── */
  const scoreEl = root.querySelector<HTMLElement>(".lab-score, [data-lab-score]");
  const scoreValue = root.querySelector<HTMLElement>("[data-lab-score-value], .lab-score > b");
  const announce = root.querySelector<HTMLElement>("[data-lab-announce], .lab-announce");
  const scoreLabel = root.dataset.labScoreLabel ?? copy.score ?? "Score";

  const barEls = [...root.querySelectorAll<HTMLElement>(".lab-tower .lab-bar")];
  const mathEls = [...root.querySelectorAll<HTMLElement>(".lab-math dd")];
  const bar = (key: (typeof BAR_KEYS)[number]) => root.querySelector<HTMLElement>(`[data-lab-bar="${key}"]`) ?? barEls[BAR_KEYS.indexOf(key)] ?? null;
  const mathRow = (key: (typeof BAR_KEYS)[number]) => root.querySelector<HTMLElement>(`[data-lab-math="${key}"]`) ?? mathEls[BAR_KEYS.indexOf(key)] ?? null;

  const ensureCapped = (capped: boolean) => {
    scoreEl?.classList.toggle("is-capped", capped);
    let tag = root.querySelector<HTMLElement>(".lab-score > em, [data-lab-capped-tag]");
    if (capped && !tag && scoreEl) {
      tag = document.createElement("em");
      tag.textContent = copy.capped ?? "";
      scoreEl.append(tag);
    } else if (!capped && tag) {
      tag.remove();
    }
    let note = root.querySelector<HTMLElement>(".lab-capped, [data-lab-capped-note]");
    if (capped && !note && scoreEl) {
      note = document.createElement("p");
      note.className = "lab-capped";
      note.textContent = copy.cappedNote ?? "";
      scoreEl.insertAdjacentElement("afterend", note);
    } else if (!capped && note) {
      note.remove();
    }
  };

  const setBar = (element: HTMLElement | null, share: number, value: string) => {
    if (!element) return;
    const fill = element.querySelector<HTMLElement>("em");
    const b = element.querySelector<HTMLElement>("b");
    if (fill) fill.style.transform = `scaleX(${Math.max(0.001, share)})`;
    if (b) b.textContent = value;
  };

  const render = () => {
    const input = readInput();
    const result = score(input);

    if (scoreValue) scoreValue.textContent = String(result.score);
    ensureCapped(result.capped);
    if (announce) announce.textContent = `${scoreLabel}: ${result.score} / 100`;

    /* The tower's bars are shares of the final scale, so a reader can see which
       term is doing the work rather than reading four unrelated numbers. */
    setBar(bar("clicks"), Math.min(1, result.incrementalClicks / 120), format(result.incrementalClicks, 1));
    setBar(bar("money"), Math.min(1, result.logTerm), format(result.valuePerMonth, 2));
    setBar(bar("log"), Math.min(1, result.logTerm), format(result.logTerm, 3));
    const factor = result.completeness * result.freshness * result.stability;
    setBar(bar("factor"), factor, format(factor, 3));

    /* The arithmetic as text, so it is quotable and readable by a screen
       reader. Written as innerHTML only to keep the bold final value; every
       number in it is one we formatted. */
    const clicks = mathRow("clicks");
    if (clicks) {
      clicks.innerHTML =
        `${format(result.reachableImpressions, 0)} × ${format(result.targetCtr * 100, 1)}% − ` +
        `${format(result.currentCtr * 100, 2)}% = <b>${format(result.incrementalClicks, 1)}</b>`;
    }
    const money = mathRow("money");
    if (money) {
      money.innerHTML =
        `${format(result.incrementalClicks, 1)} × ${format(result.winChance, 2)} × ${format(result.businessValue, 2)} × ` +
        `${format(result.relevance, 2)} × ${format(result.intentMultiplier, 2)} × ${format(result.moneyTerm, 2)} = ` +
        `<b>${format(result.valuePerMonth, 2)}</b>`;
    }
    const log = mathRow("log");
    if (log) {
      log.innerHTML = `log₁₀(1 + ${format(result.valuePerMonth, 2)}) ÷ log₁₀(1 + 400) = <b>${format(result.logTerm, 3)}</b>`;
    }
    const factorEl = mathRow("factor");
    if (factorEl) {
      factorEl.innerHTML =
        `${format(result.completeness, 2)} × ${format(result.freshness, 2)} × ${format(result.stability, 2)} = ` +
        `<b>${format(factor, 3)}</b>`;
    }
  };

  for (const [, element] of sliders) element.addEventListener("input", render);
  for (const group of groups) {
    group.element?.addEventListener("click", (event) => {
      const button = (event.target as HTMLElement | null)?.closest<HTMLElement>("button");
      if (!button || !group.buttons.includes(button)) return;
      group.buttons.forEach((option) => option.setAttribute("aria-pressed", String(option === button)));
      render();
    });
  }
  root.querySelector<HTMLElement>("[data-lab-reset], .lab-reset")?.addEventListener("click", () => {
    setControls(WORKED_EXAMPLE);
    render();
  });

  setControls(readInput());
  render();
}
