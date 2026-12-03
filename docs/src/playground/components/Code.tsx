import { createEffect, createMemo, createSignal, For, onCleanup } from "solid-js";
import { hintScroll } from "@/lib/scroll-hint";

export interface SourceFile {
  path: string;
  /** Each line, highlighted. A word with a hover has its index in `types` as `data-type`. */
  code: readonly string[];
  /** What TypeScript says about its words: the type, highlighted, then the documentation. */
  types: readonly string[];
}

// As in VS Code, a hover shows once the pointer has rested on a word for
// `editor.hover.delay`. It hides once the pointer has been off any word for
// `editor.hover.hidingDelay`, and pointing at another word keeps it until
// that word's hover takes its place.
const HOVER_DELAY = 300;
const HIDING_DELAY = 300;

/** A word's hover that's open, and the word's place, from the top left of the source. */
interface Hover {
  path: string;
  word: HTMLElement;
  html: string;
  left: number;
  top: number;
  bottom: number;
  /** How much of the source is in view above the word. */
  room: number;
}

/** The word with a hover that `event` is on, if it's on one. */
const hovered = (event: Event) => (event.target as Element).closest<HTMLElement>("[data-type]");

/**
 * A hover, above its word if there's room and under it if not, and at its
 * left or as near it as fits. Once it's `leaving`, it fades, then it's `gone`.
 */
function HoverBox(props: { hover: Hover; leaving: boolean; onGone: () => void }) {
  let el!: HTMLDivElement;
  createEffect(
    () => props.hover,
    (hover) => {
      const gap = 4;
      const above = hover.room >= el.offsetHeight + gap;
      el.style.top = `${above ? hover.top - el.offsetHeight - gap : hover.bottom + gap}px`;
      el.style.left = `${Math.max(0, Math.min(hover.left, el.parentElement!.clientWidth - el.offsetWidth))}px`;
    },
  );
  createEffect(
    () => props.leaving,
    (leaving) => {
      if (!leaving) {
        return;
      }
      el.classList.add("leaving");
      const fading = el
        .getAnimations()
        .filter((animation) => animation instanceof CSSAnimation && animation.animationName === "hover-out");
      void Promise.all(fading.map((animation) => animation.finished)).then(props.onGone, props.onGone);
    },
  );
  return <div ref={(e) => (el = e)} class="hover surface" innerHTML={props.hover.html} />;
}

/** The last part of `path`. */
export const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * The runs of consecutive `lines`, each as `"<lines before it>:<lines in it>"`.
 * They're strings so that a run that stays lit keeps its element.
 */
export function litRuns(lines: ReadonlySet<number> = new Set()): string[] {
  const runs: [number, number][] = [];
  for (const n of [...lines].sort((a, b) => a - b)) {
    const last = runs.at(-1);
    if (last && last[0] + last[1] === n - 1) {
      last[1]++;
    } else {
      runs.push([n - 1, 1]);
    }
  }
  return runs.map(([first, count]) => `${first}:${count}`);
}

/** A scenario's source, a file at a time, with the lines that are lit. Another file with lines lit is marked. */
export function Code(props: {
  files: readonly SourceFile[];
  shown: string;
  lit: Map<string, Set<number>>;
  /** What the lit lines are for, whose colour they take. */
  kind?: string;
  onShow: (path: string) => void;
  onHoverLine: (at: { file: string; line: number } | null) => void;
}) {
  const file = () => props.files.find((f) => f.path === props.shown) ?? props.files[0];
  // Each run of lit lines is lit as one box. Safari can leave a hairline
  // between the boxes of two lines, as lines start partway into a pixel.
  const runs = createMemo(() => litRuns(props.lit.get(file().path)));

  let box!: HTMLDivElement;
  /** The hovers on show: the open one, and those fading. */
  const [hovers, setHovers] = createSignal<Hover[]>([]);
  const [open, setOpen] = createSignal<Hover | null>(null);
  /** The hover that's open, if it's for the file that's shown. */
  const shown = () => (open()?.path === file().path ? open() : null);
  let showing: ReturnType<typeof setTimeout> | undefined;
  let hiding: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    clearTimeout(showing);
    clearTimeout(hiding);
  });

  function show(word: HTMLElement) {
    clearTimeout(showing);
    clearTimeout(hiding);
    const at = word.getBoundingClientRect();
    const base = box.getBoundingClientRect();
    const hover = {
      path: file().path,
      word,
      html: file().types[Number(word.dataset.type)],
      left: at.left - base.left,
      top: at.top - base.top,
      bottom: at.bottom - base.top,
      room: at.top - Math.max(base.top, 0),
    };
    setHovers((list) => [...list, hover]);
    setOpen(hover);
  }
  function hide() {
    clearTimeout(showing);
    clearTimeout(hiding);
    setOpen(null);
  }
  const hideSoon = () => {
    clearTimeout(hiding);
    hiding = setTimeout(hide, HIDING_DELAY);
  };
  /** The mouse moved onto `word`, or off any word. */
  function point(word: HTMLElement | null) {
    clearTimeout(showing);
    if (word && word === open()?.word) {
      clearTimeout(hiding);
    } else if (word) {
      clearTimeout(hiding);
      showing = setTimeout(() => show(word), HOVER_DELAY);
    } else if (open()) {
      hideSoon();
    }
  }

  // A word is marked while its hover is open. Pressing anywhere but a word,
  // or Escape, closes it.
  createEffect(shown, (hover) => {
    if (!hover) {
      return;
    }
    hover.word.toggleAttribute("data-open", true);
    const away = (event: PointerEvent) => {
      if (!hovered(event)) {
        hide();
      }
    };
    const escape = (event: KeyboardEvent) => event.key === "Escape" && hide();
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      hover.word.removeAttribute("data-open");
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  });

  return (
    <div class="code" data-kind={props.kind} ref={(e) => (box = e)}>
      <div class="files" role="tablist" ref={hintScroll}>
        <For each={props.files}>
          {(f) => (
            <button
              role="tab"
              aria-selected={f.path === file().path ? "true" : "false"}
              class={{ lit: f.path !== file().path && (props.lit.get(f.path)?.size ?? 0) > 0 }}
              onClick={() => props.onShow(f.path)}
            >
              {fileName(f.path)}
            </button>
          )}
        </For>
      </div>
      <pre
        ref={hintScroll}
        onMouseOver={(event) => {
          const n = (event.target as Element).closest<HTMLElement>("[data-n]")?.dataset.n;
          props.onHoverLine(n ? { file: file().path, line: Number(n) } : null);
        }}
        onMouseLeave={() => props.onHoverLine(null)}
        // A mouse opens a hover by resting on its word, and a finger by
        // tapping it. A click in the source closes it, as does scrolling.
        onPointerOver={(event) => event.pointerType === "mouse" && point(hovered(event))}
        onPointerLeave={(event) => event.pointerType === "mouse" && point(null)}
        onPointerDown={(event) => event.pointerType === "mouse" && hide()}
        onPointerUp={(event) => {
          if (event.pointerType !== "mouse") {
            const word = hovered(event);
            if (word && word !== open()?.word) {
              show(word);
            } else {
              hide();
            }
          }
        }}
        onScroll={hide}
      >
        <code>
          <For each={runs()}>
            {(run) => {
              const [first, count] = run.split(":");
              return <span class="lit" style={{ "--first": first, "--count": count }} />;
            }}
          </For>
          <For each={file().code}>{(line, i) => <span class="line" data-n={i() + 1} innerHTML={line} />}</For>
        </code>
      </pre>
      <For each={hovers()}>
        {(hover) => (
          <HoverBox
            hover={hover}
            leaving={hover !== shown()}
            onGone={() => setHovers((list) => list.filter((other) => other !== hover))}
          />
        )}
      </For>
    </div>
  );
}
