import { store } from "./store.svelte";

/** When a published change reaches the site, for the messages that say so: it depends on how the site gets its content (Settings > Publishing). */
export const reaches = () => (!store.deploy ? "straight away, from the content API" : store.auto ? "automatically in a moment" : "on the next Deploy");
