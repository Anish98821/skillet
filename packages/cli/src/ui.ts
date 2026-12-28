// Terminal presentation: colour, the banner, a spinner. Colour only on a TTY and never with NO_COLOR,
// so piped output stays plain text. --json output never goes through here.

type Stream = NodeJS.WriteStream;
export type Paint = Record<"brand" | "ok" | "bad" | "warn" | "dim" | "bold" | "url" | "proposal" | "recommended" | "mandated", (s: string) => string>;

export function paint(stream: Stream): Paint {
  const on = !process.env.NO_COLOR && (Boolean(stream.isTTY) || !!process.env.FORCE_COLOR);
  const truecolor = !!(process.env.COLORTERM || process.env.WT_SESSION);
  const w = (open: string, close: string) => (s: string) => (on ? `\x1b[${open}m${s}\x1b[${close}m` : s);
  const rgb = (r: number, g: number, b: number, basic: string) => (truecolor ? `38;2;${r};${g};${b}` : basic);
  const herb = rgb(61, 220, 151, "32");
  const tomato = rgb(242, 92, 84, "31");
  const yolk = rgb(255, 209, 102, "33");
  return {
    brand: w(herb, "39"),
    ok: w(herb, "39"),
    bad: w(tomato, "39"),
    warn: w(yolk, "39"),
    dim: w("2", "22"),
    bold: w("1", "22"),
    url: w(`4;${rgb(124, 196, 255, "36")}`, "39;24"),
    proposal: w(yolk, "39"),
    recommended: w(herb, "39"),
    mandated: w(tomato, "39"),
  };
}

export const out = paint(process.stdout);
export const err = paint(process.stderr);

/** Left margin for every human-readable line, as in asr. */
export const M = "  ";

const ART = [
  "█▀ █▄▀ █ █   █   █▀▀ ▀█▀",
  "▄█ █ █ █ █▄▄ █▄▄ ██▄  █ ",
];

export function banner(p: Paint = out): string {
  return ["", ...ART.map((l) => M + p.brand(l)), M + p.dim("shared agent skills, shaped by your team"), ""].join("\n");
}

export const stageMark: Record<string, string> = { proposal: "○", recommended: "●", mandated: "■" };

export function stage(p: Paint, s: string): string {
  const f = (p as Record<string, (x: string) => string>)[s] ?? ((x: string) => x);
  return f(`${stageMark[s] ?? "·"} ${s}`);
}

/** A labelled rule: ── label ───────── */
export function rule(p: Paint, label: string, width = 46): string {
  const rest = Math.max(3, width - label.length - 4);
  return M + p.dim("── ") + label + " " + p.dim("─".repeat(rest));
}

/** Braille spinner on stderr while waiting on GitHub; silent when stderr isn't a terminal. */
export class Spinner {
  private static frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  private timer: NodeJS.Timeout | null = null;
  private i = 0;
  constructor(
    private label: string,
    private enabled = Boolean(process.stderr.isTTY),
  ) {}
  start(): this {
    if (!this.enabled) return this;
    process.stderr.write("\x1b[?25l");
    this.draw();
    this.timer = setInterval(() => this.draw(), 80);
    this.timer.unref();
    return this;
  }
  private draw() {
    process.stderr.write(`\r\x1b[2K${M}${err.brand(Spinner.frames[this.i++ % Spinner.frames.length])} ${err.dim(this.label)}`);
  }
  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    process.stderr.write("\r\x1b[2K\x1b[?25h");
  }
}

export async function spin<T>(label: string, enabled: boolean, work: () => Promise<T>): Promise<T> {
  const s = new Spinner(label, enabled && Boolean(process.stderr.isTTY)).start();
  try {
    return await work();
  } finally {
    s.stop();
  }
}
