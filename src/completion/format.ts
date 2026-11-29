/** Shell callback wire formats, independent of script generation. */
import type { Suggestion } from "../types.js";
import type { Shell } from "../completion.js";
import { psQuote, nuQuote, startsWithAnyCase } from "./shell.js";

interface Candidate {
  value: string;
  /** The suggestion's description, on one line, or "". */
  description: string;
  incomplete: boolean | undefined;
}

interface Formatter {
  lines(candidates: readonly Candidate[], word: string): string[];
}

const bash: Formatter = {
  lines(candidates, word) {
    const lines: string[] = [];
    for (const { value, incomplete } of candidates) {
      const text = value.replace(/[ '"\\$`|&;()<>{}*?[!#~]/g, "\\$&");
      if (text.startsWith(word)) {
        lines.push(incomplete ? text : `${text} `);
      }
    }
    return lines;
  },
};

const zsh: Formatter = {
  lines(candidates) {
    return candidates.map(({ value, description, incomplete }) => {
      // `_describe` splits at the first colon without a backslash before it,
      // then removes the backslashes from both parts.
      const text = value.replace(/[\\:]/g, "\\$&");
      const line = description ? `${text}:${description.replaceAll("\\", "\\\\")}` : text;
      return incomplete ? `${line}\t` : line;
    });
  },
};

const fish: Formatter = {
  lines(candidates, word) {
    // Fish takes the values that start with the word as written, or else in any case.
    let matches = candidates.filter(({ value }) => value.startsWith(word));
    if (matches.length === 0) {
      matches = candidates.filter(({ value }) => startsWithAnyCase(value, word));
    }
    const only = matches.length === 1 ? matches[0] : undefined;
    const lines: string[] = [];
    for (const candidate of candidates) {
      const { value, description } = candidate;
      lines.push(description ? `${value}\t${description}` : value);
      if (candidate === only && candidate.incomplete) {
        lines.push(`${value}.`);
      }
    }
    return lines;
  },
};

const powershell: Formatter = {
  lines(candidates, word) {
    const lines: string[] = [];
    for (const { value, description } of candidates) {
      if (startsWithAnyCase(value, word)) {
        const text = /[\s'"`$&|;,(){}<>@#\u2018-\u201e]/.test(value) ? psQuote(value) : value;
        // A CompletionResult needs a tooltip, so the value stands in for a
        // missing description.
        lines.push(`${text}\t${value}\t${description || value}`);
      }
    }
    return lines;
  },
};

const nushell: Formatter = {
  lines(candidates, word) {
    const lines: string[] = [];
    for (const { value, description } of candidates) {
      if (startsWithAnyCase(value, word)) {
        const text = /[\s'"`$|;#()[\]{}]/.test(value) ? nuQuote(value) : value;
        lines.push(description ? `${text}\t${description}` : text);
      }
    }
    return lines;
  },
};

const shells: Record<Shell, Formatter> = { bash, zsh, fish, powershell, nushell };

/**
 * Write suggestions as the lines `shell`'s completion script reads, one line
 * per name. `word` is the word being completed, as the script passed it. Each
 * name of a suggestion gets its description, so fish and zsh show the names
 * that share it together, as they do for their own completions.
 *
 * A value with a tab or line break doesn't fit on a line, so it's left out.
 * A description's tabs and line breaks become spaces.
 */
export function formatCandidates(
  suggestions: readonly Suggestion[],
  shell: Shell,
  word: string,
  nativeArgument = false,
): string[] {
  const candidates: Candidate[] = [];
  for (const { name, description, incomplete } of suggestions) {
    const shown = description?.replace(/\s*[\t\n\r]\s*/g, " ").trim() ?? "";
    for (const value of typeof name === "string" ? [name] : name) {
      if (value !== "" && !/[\t\n\r]/.test(value)) {
        candidates.push({ value, description: shown, incomplete });
      }
    }
  }
  // Native shells combine these records with their own paths and static rules.
  // Keeping the incomplete flag lets each shell control its insertion suffix.
  if (nativeArgument) {
    return candidates.map(
      ({ value, description, incomplete }) => `${value}\t${description}\t${incomplete ? 1 : 0}`,
    );
  }
  return shells[shell].lines(candidates, word);
}
