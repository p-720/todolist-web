import { writable } from "svelte/store";

export const PALETTES = [
  { id: "midnight", name: "Midnight", swatch: "linear-gradient(135deg, #cba6f7, #11131a)" },
  { id: "pine", name: "Pine", swatch: "linear-gradient(135deg, #e28a5f, #0f1411)" },
  { id: "rosewood", name: "Rosewood", swatch: "linear-gradient(135deg, #f38ba8, #171017)" },
  { id: "ocean", name: "Ocean", swatch: "linear-gradient(135deg, #89dceb, #0c1518)" },
];

const KEY = "pomotasker:palette";

let initial = "midnight";
if (typeof window !== "undefined") {
  const saved = window.localStorage.getItem(KEY);
  if (PALETTES.some((p) => p.id === saved)) initial = saved;
}

export const paletteStore = writable(initial);

export function initPalette() {
  const apply = (id) => {
    if (typeof document !== "undefined") document.documentElement.dataset.palette = id;
    if (typeof window !== "undefined") window.localStorage.setItem(KEY, id);
  };
  apply(initial);
  return paletteStore.subscribe(apply);
}
