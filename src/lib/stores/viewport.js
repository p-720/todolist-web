import { readable } from "svelte/store";

// The layout switches from phone to desktop shape at the same width the stylesheets
// use, so nothing needs a second breakpoint to agree with.
export const isNarrow = readable(false, (set) => {
	// Subscribed during SSR too, where there is no matchMedia to ask.
	if (typeof window === "undefined") return;
	const mq = window.matchMedia("(max-width: 899px)");
	const update = () => set(mq.matches);
	update();
	mq.addEventListener("change", update);
	return () => mq.removeEventListener("change", update);
});
