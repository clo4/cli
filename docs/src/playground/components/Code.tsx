import { createMemo, For } from "solid-js";
import { hintScroll } from "@/lib/scroll-hint";

export interface SourceFile {
  path: string;
  /** Each line, highlighted. */
  code: readonly string[];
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
  return (
    <div class="code" data-kind={props.kind}>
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
    </div>
  );
}
