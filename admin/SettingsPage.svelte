<script lang="ts">
  import { store } from "./store.svelte";
  import PublishSettings from "./PublishSettings.svelte";
  import SignInSettings from "./SignInSettings.svelte";
  import PeopleSettings from "./PeopleSettings.svelte";
  import AppsSettings from "./AppsSettings.svelte";
  import NotifySettings from "./NotifySettings.svelte";
  import SearchSettings from "./SearchSettings.svelte";
  import BackupSettings from "./BackupSettings.svelte";
  import HistorySettings from "./HistorySettings.svelte";
  import LanguageSettings from "./LanguageSettings.svelte";
  import ContentApiSettings from "./ContentApiSettings.svelte";
  import ProfileSettings from "./ProfileSettings.svelte";
  import TwoFactorSettings from "./TwoFactorSettings.svelte";
  import AppearanceSettings from "./AppearanceSettings.svelte";
  import ModelSettings from "./ModelSettings.svelte";
  import { settingsHome, settingsTabs } from "./settingsTabs";
  import SetupChecklist from "./SetupChecklist.svelte";
  import ImportExportSettings from "./ImportExportSettings.svelte";
  import WebhookSettings from "./WebhookSettings.svelte";
  import TemplateActionSettings from "./TemplateActionSettings.svelte";
  import HelpIcon from "./HelpIcon.svelte";

  let { section }: { section?: string } = $props();
  const owner = $derived(store.me?.role === "owner");
  const tabs = $derived(settingsTabs(owner, !!store.setup && !store.setup.complete));
  // the help page that explains a section, when there is one
  const HELP: Record<string, string> = { publishing: "publishing", "content-api": "delivery-api", languages: "languages", models: "language-models", history: "backups-and-history", backups: "backups-and-history", security: "two-factor" };
  const current = $derived(tabs.find((t) => t.id === section)?.id ?? settingsHome(tabs));
  const tab = $derived(tabs.find((t) => t.id === current)!);
</script>

<header class="tabhead">
  <div><h1>{tab.label}</h1><p class="muted">{tab.desc}</p></div>
  {#if HELP[current]}<a class="icon-btn quiet" href="#/help/{HELP[current]}" aria-label="Help with this section" title="Help with this section"><HelpIcon /></a>{/if}
</header>
{#if current === "setup"}<SetupChecklist />
{:else if current === "profile"}<ProfileSettings />
{:else if current === "security"}<TwoFactorSettings />
{:else if current === "publishing"}<PublishSettings />
{:else if current === "signin"}<SignInSettings />
{:else if current === "people"}<PeopleSettings />
{:else if current === "notifications"}<NotifySettings />
{:else if current === "search"}<SearchSettings />
{:else if current === "languages"}<LanguageSettings />
{:else if current === "models"}<ModelSettings />
{:else if current === "actions"}<TemplateActionSettings />
{:else if current === "history"}<HistorySettings />
{:else if current === "content-api"}<ContentApiSettings />
{:else if current === "webhooks"}<WebhookSettings />
{:else if current === "backups"}<BackupSettings />
{:else if current === "transfer"}<ImportExportSettings />
{:else if current === "appearance"}<AppearanceSettings />
{:else}<AppsSettings />{/if}
