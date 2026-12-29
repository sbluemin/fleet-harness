import type { FleetChromeResult } from "@fleet-console/protocol/desktop";

type Input = Record<string, unknown>;
type Run = (action: string, input: Input) => Promise<FleetChromeResult>;
interface Step { readonly name: string; readonly input: Input }
interface OpenTab { readonly id: string; readonly title: string; readonly url: string; readonly groupTitle: string | null; readonly busy: boolean }
interface Listing { readonly tabs: readonly OpenTab[]; readonly currentTabId: string | null; readonly previousTabId?: string; readonly activeGroup: string | null }

const MAX_RELATED_TABS = 10;
const RELOADED_NOTE = "This tab was already open, but Chrome had unloaded it or it had failed to load, so it was reloaded.";
const REUSED_NOTE = "This tab was already open and was not reloaded. It may hold earlier input or outdated content. Ask before refreshing. To refresh it, call navigate with url \"reload\".";
/** These steps leave the selection as it is, so a later navigate still starts without a tab. */
const KEEPS_SELECTION: ReadonlySet<string> = new Set(["tabs_context", "compare_tabs"]);
/** Someone took, moved or closed the tab after it was listed. */
const NO_LONGER_REUSABLE: ReadonlySet<string> = new Set(["tab_in_use", "tab_closed", "tab_not_found", "chrome_tab_outside_group"]);

const record = (value: unknown): Input | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Input : null;

function webUrl(value: unknown): URL | null {
  if (typeof value !== "string" || !/^https?:\/\//iu.test(value.trim())) return null;
  return URL.parse(value.trim());
}

const siteOf = (url: URL) => url.host.replace(/^www\./u, "");

/** The tab address a step may open. A navigate that names its tab never opens one. */
function openingUrl({ name, input }: Step): URL | null {
  return name === "tabs_create" || (name === "navigate" && !input.tabId) ? webUrl(input.url) : null;
}

function readListing(result: FleetChromeResult): Listing | null {
  const value = result.error ? null : record(result.value);
  return value && Array.isArray(value.tabs) && value.currentTabId !== undefined ? value as unknown as Listing : null;
}

/** A listing can include tabs the person dragged out of the group. Those are theirs now. */
function reusableTab(listing: Listing, url: URL): OpenTab | undefined {
  if (listing.activeGroup === null) return;
  let first: OpenTab | undefined;
  for (const tab of listing.tabs) {
    // Only the previous tab can take precedence over the first match.
    if (first && tab.id !== listing.previousTabId) continue;
    if (tab.busy || tab.groupTitle !== listing.activeGroup || webUrl(tab.url)?.href !== url.href) continue;
    if (listing.previousTabId === undefined || tab.id === listing.previousTabId) return tab;
    first = tab;
  }
  return first;
}

/**
 * Chrome puts background tabs to sleep, and a page can fail to load. Neither has a document to operate, so scripts are
 * refused. An active tab is never asleep, so one that refuses scripts is left alone in case a person is using it.
 */
function needsReload(value: Input): boolean {
  return value.active === false && typeof value.overlayReason === "string" && /^restricted_page$|error page/iu.test(value.overlayReason);
}

/** Only a step that opened a tab returns a tabId. Navigating the selected tab does not. */
function describeOpened(listing: Listing, step: Step, value: unknown, closed: ReadonlySet<unknown>): unknown {
  const url = openingUrl(step);
  const opened = record(value);
  if (!url || typeof opened?.tabId !== "string") return value;
  const site = siteOf(url);
  const relatedTabs = [];
  for (const tab of listing.tabs) {
    if (closed.has(tab.id)) continue;
    const address = tab.url;
    const other = webUrl(address);
    if (!other || siteOf(other) !== site) continue;
    relatedTabs.push({ tabId: tab.id, title: tab.title, url: address, busy: tab.busy });
    if (relatedTabs.length === MAX_RELATED_TABS) break;
  }
  return { ...opened, reused: false, ...(relatedTabs.length ? { relatedTabs } : {}) };
}

/**
 * Runs a Chrome command. A navigate that would open a tab continues a free tab at the same address instead,
 * by selecting it, so the page is not reloaded. Every opened tab reports the other tabs on its site.
 *
 * This lives in Console rather than the extension, so it works without an extension update.
 */
export async function runWithTabReuse(run: Run, action: string, input: Input): Promise<FleetChromeResult> {
  const batch = action === "browser_batch";
  const steps = batch ? input.actions as readonly Step[] : [{ name: action, input }];
  if (!steps.some(({ name, input }) => (name === "navigate" || name === "tabs_create") && webUrl(input.url))) return run(action, input);
  const listing = readListing(await run("tabs_context", {}));
  if (!listing) return run(action, input);

  const first = steps.findIndex((step) => !KEEPS_SELECTION.has(step.name));
  const step = steps[first]!;
  const url = step.name === "navigate" ? webUrl(step.input.url) : null;
  if (!url) return describe(await run(action, input));

  const { groupTitle } = step.input;
  const target = step.input.tabId ?? listing.currentTabId;
  const tab = target
    ? listing.tabs.find((candidate) => candidate.id === target && webUrl(candidate.url)?.href === url.href)
    : reusableTab(listing, url);
  if (target && !tab) return describe(await run(action, input));
  const select = { tabId: tab?.id, ...(groupTitle ? { groupTitle } : {}) };
  // Selecting first claims the tab, so a race with another participant is settled before the batch runs.
  const selected = tab ? await run("tabs_select", select) : null;
  if (selected?.error && (target || !NO_LONGER_REUSABLE.has(selected.error))) return selected;
  const page = selected?.error ? null : record(selected?.value);
  // The tab may have moved to another page after it was listed, for example to a sign-in page.
  const claimed = page && webUrl(page.url)?.href === url.href ? page : null;
  if (target && !claimed) return { error: "chrome_tab_changed" };
  const reload = !target && claimed !== null && needsReload(claimed);
  if (reload) {
    const reloaded = await run("navigate", { tabId: select.tabId, url: "reload" });
    if (reloaded.error) return reloaded;
  }
  const reuse = { reused: true, note: reload ? RELOADED_NOTE : REUSED_NOTE };
  if (claimed && !batch) {
    const { overlayActive: _active, overlayReason: _reason, ...rest } = claimed;
    return { value: { ...(reload ? rest : claimed), ...reuse } };
  }
  // Not navigate: a parallel call may have selected a tab by now, and navigate would replace its page.
  const resolved = claimed ? { name: "tabs_select", input: select } : { name: "tabs_create", input: step.input };
  return describe(batch
    ? await run(action, { ...input, actions: steps.with(first, resolved) })
    : await run(resolved.name, resolved.input), claimed ? reuse : null);

  function describe(result: FleetChromeResult, reuse: Input | null = null): FleetChromeResult {
    if (result.error) return result;
    if (!batch) return { ...result, value: describeOpened(listing!, steps[0]!, result.value, new Set()) };
    const value = record(result.value);
    if (!value || !Array.isArray(value.results)) return result;
    const closed = new Set<unknown>();
    const results = (value.results as Input[]).map((entry, index) => {
      const name = steps[index]!.name;
      if (entry.error) return { ...entry, name };
      if (name === "tabs_close") closed.add(record(entry.value)?.tabId);
      return {
        ...entry, name,
        value: reuse && index === first
          ? { ...record(entry.value), ...reuse }
          : describeOpened(listing!, steps[index]!, entry.value, closed),
      };
    });
    return { ...result, value: { ...value, results } };
  }
}
