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
  import AppearanceSettings from "./AppearanceSettings.svelte";
  import ModelSettings from "./ModelSettings.svelte";
  import { settingsTabs } from "./settingsTabs";

  let { section }: { section?: string } = $props();
  const owner = $derived(store.me?.role === "owner");
  const tabs = $derived(settingsTabs(owner));
  const current = $derived(tabs.find((t) => t.id === section)?.id ?? tabs[0].id);
</script>

<header><h1>{tabs.find((t) => t.id === current)?.label}</h1></header>
{#if current === "profile"}<ProfileSettings />
{:else if current === "publishing"}<PublishSettings />
{:else if current === "signin"}<SignInSettings />
{:else if current === "people"}<PeopleSettings />
{:else if current === "notifications"}<NotifySettings />
{:else if current === "search"}<SearchSettings />
{:else if current === "languages"}<LanguageSettings />
{:else if current === "models"}<ModelSettings />
{:else if current === "history"}<HistorySettings />
{:else if current === "content-api"}<ContentApiSettings />
{:else if current === "backups"}<BackupSettings />
{:else if current === "appearance"}<AppearanceSettings />
{:else}<AppsSettings />{/if}
