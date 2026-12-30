// The filter field above a list that the browser holds in full: Playlists,
// Watch Later, one playlist, and History. src/shared/textFilter.ts owns what
// matches.

const ICON_FILTER: string =
  '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>';

export interface FilterField {
  element: HTMLElement;
  /** The text typed so far. */
  query: () => string;
}

/** onInput runs after every keystroke. */
export function createFilterField(
  label: string,
  onInput: () => void,
): FilterField {
  const element: HTMLLabelElement = document.createElement("label");
  element.className = "filter-field";
  element.innerHTML = ICON_FILTER;
  const input: HTMLInputElement = document.createElement("input");
  input.type = "search";
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.setAttribute("enterkeyhint", "search");
  input.addEventListener("input", onInput);
  element.appendChild(input);
  return { element, query: (): string => input.value };
}
