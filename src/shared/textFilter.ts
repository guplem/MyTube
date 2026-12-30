// The one matching rule of every filter field: a text matches when it contains
// the query. Case and accents do not matter.

// Lower case without accents, so "musica" finds "Música clásica".
function foldForSearch(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/** The items with a text that contains the query, in their own order. A blank
 *  query keeps them all. */
export function filterByText<Item>(
  items: Item[],
  query: string,
  textsOf: (item: Item) => string[],
): Item[] {
  const needle: string = foldForSearch(query.trim());
  if (needle === "") return items;
  return items.filter((item: Item): boolean =>
    textsOf(item).some((text: string): boolean =>
      foldForSearch(text).includes(needle),
    ),
  );
}
